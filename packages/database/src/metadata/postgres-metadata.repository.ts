import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  CreateFieldRecord,
  CreateObjectRecord,
  CreateRelationRecord,
  MetadataEngineError,
  MetadataFieldDefinition,
  MetadataObjectDefinition,
  MetadataObjectPage,
  MetadataObjectWithChildren,
  MetadataRelationDefinition,
  MetadataSchemaSnapshot,
  MetadataRepository,
  MetadataScope,
  MetadataTransaction,
  MAX_METADATA_FIELDS_PER_OBJECT,
  MAX_METADATA_RELATIONS_PER_OBJECT,
  UpdateFieldInput,
  UpdateObjectInput,
  UpdateRelationInput,
} from '@solvia/metadata-engine';
import { DataSource, EntityManager, In, QueryFailedError } from 'typeorm';

import {
  MetadataFieldEntity,
  MetadataObjectEntity,
  MetadataRelationEntity,
} from './metadata.entities';
import { getPostgresMetadataManager } from './postgres-metadata.transaction';

@Injectable()
export class PostgresMetadataRepository implements MetadataRepository {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async createObject(
    scope: MetadataScope,
    input: CreateObjectRecord,
    transaction?: MetadataTransaction,
  ): Promise<MetadataObjectWithChildren> {
    return await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const objectRepository = manager.getRepository(MetadataObjectEntity);
          const fieldRepository = manager.getRepository(MetadataFieldEntity);
          const object = await objectRepository.save(
            objectRepository.create({
              workspaceId: scope.workspaceId,
              universalId: input.universalId,
              name: input.name,
              label: input.label,
              description: input.description ?? null,
              origin: input.origin,
              version: 1,
            }),
          );

          if (input.fields.length > 0) {
            await fieldRepository.save(
              input.fields.map((field) =>
                fieldRepository.create({
                  workspaceId: scope.workspaceId,
                  objectId: object.id,
                  universalId: field.universalId,
                  name: field.name,
                  label: field.label,
                  dataType: field.dataType,
                  description: field.description ?? null,
                  constraints: field.constraints,
                  origin: field.origin,
                  version: 1,
                }),
              ),
            );
          }

          const [created] = await this.loadObjectsWithChildren(manager, scope, [
            object,
          ]);

          return created;
        }),
    );
  }

  async getObject(
    scope: MetadataScope,
    objectId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataObjectWithChildren | null> {
    return await this.withManager(
      transaction,
      'REPEATABLE READ',
      async (manager) => {
        const object = await manager
          .getRepository(MetadataObjectEntity)
          .findOneBy({ workspaceId: scope.workspaceId, id: objectId });

        if (!object) {
          return null;
        }

        const [item] = await this.loadObjectsWithChildren(manager, scope, [
          object,
        ]);

        return item;
      },
    );
  }

  async getSchemaSnapshot(
    scope: MetadataScope,
    objectId: string,
    transaction: MetadataTransaction,
  ): Promise<MetadataSchemaSnapshot | null> {
    return await this.withManager(
      transaction,
      'REPEATABLE READ',
      async (manager) => {
        const objectRepository = manager.getRepository(MetadataObjectEntity);
        const root = await objectRepository.findOneBy({
          workspaceId: scope.workspaceId,
          id: objectId,
        });

        if (!root) {
          return null;
        }

        const [rootWithChildren] = await this.loadObjectsWithChildren(
          manager,
          scope,
          [root],
        );
        const relatedObjectIds = [
          ...new Set(
            rootWithChildren.relations.flatMap((relation) => [
              relation.sourceObjectId,
              relation.targetObjectId,
            ]),
          ),
        ];
        const relatedObjects =
          relatedObjectIds.length === 0
            ? []
            : await objectRepository.find({
                where: {
                  workspaceId: scope.workspaceId,
                  id: In(relatedObjectIds),
                },
                order: { id: 'ASC' },
              });
        const objectsById = new Map(
          [root, ...relatedObjects].map((object) => [object.id, object]),
        );
        const objects = await this.loadObjectsWithChildren(
          manager,
          scope,
          [...objectsById.values()].sort((left, right) =>
            left.id.localeCompare(right.id),
          ),
        );

        return {
          workspaceId: scope.workspaceId,
          rootObjectId: objectId,
          objects,
          objectVersionById: Object.fromEntries(
            objects.map((object) => [object.id, object.version]),
          ),
        };
      },
    );
  }

  async listObjects(
    scope: MetadataScope,
    options: { limit: number; after?: string },
    transaction?: MetadataTransaction,
  ): Promise<MetadataObjectPage> {
    return await this.withManager(
      transaction,
      'REPEATABLE READ',
      async (manager) => {
        const query = manager
          .getRepository(MetadataObjectEntity)
          .createQueryBuilder('object')
          .where('object.workspaceId = :workspaceId', {
            workspaceId: scope.workspaceId,
          })
          .orderBy('object.id', 'ASC')
          .take(options.limit + 1);

        if (options.after) {
          query.andWhere('object.id > :after', { after: options.after });
        }

        const rows = await query.getMany();
        const hasNextPage = rows.length > options.limit;
        const objects = rows.slice(0, options.limit);
        const items = await this.loadObjectsWithChildren(
          manager,
          scope,
          objects,
        );

        return {
          items,
          nextCursor: hasNextPage ? (objects.at(-1)?.id ?? null) : null,
        };
      },
    );
  }

  async updateObject(
    scope: MetadataScope,
    objectId: string,
    expectedVersion: number,
    patch: UpdateObjectInput,
    transaction?: MetadataTransaction,
  ): Promise<MetadataObjectDefinition> {
    return await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const object = await this.lockObject(
            manager,
            scope.workspaceId,
            objectId,
          );
          this.assertVersion(object.version, expectedVersion);
          Object.assign(object, this.definedProperties(patch));
          object.version += 1;

          return await manager.getRepository(MetadataObjectEntity).save(object);
        }),
    );
  }

  async deleteObject(
    scope: MetadataScope,
    objectId: string,
    expectedVersion: number,
    transaction?: MetadataTransaction,
  ): Promise<void> {
    await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const object = await this.lockObject(
            manager,
            scope.workspaceId,
            objectId,
          );
          this.assertVersion(object.version, expectedVersion);
          const relationCount = await manager
            .getRepository(MetadataRelationEntity)
            .createQueryBuilder('relation')
            .where('relation.workspaceId = :workspaceId', {
              workspaceId: scope.workspaceId,
            })
            .andWhere(
              '(relation.sourceObjectId = :objectId OR relation.targetObjectId = :objectId)',
              { objectId },
            )
            .getCount();

          if (relationCount > 0) {
            throw new MetadataEngineError(
              'METADATA_REFERENCED',
              'Delete relations that reference this object before deleting it',
            );
          }

          await manager.getRepository(MetadataObjectEntity).remove(object);
        }),
    );
  }

  async createField(
    scope: MetadataScope,
    objectId: string,
    input: CreateFieldRecord,
    transaction?: MetadataTransaction,
  ): Promise<MetadataFieldDefinition> {
    return await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const object = await this.lockObject(
            manager,
            scope.workspaceId,
            objectId,
          );
          const fields = manager.getRepository(MetadataFieldEntity);
          const fieldCount = await fields.countBy({
            workspaceId: scope.workspaceId,
            objectId,
          });

          if (fieldCount >= MAX_METADATA_FIELDS_PER_OBJECT) {
            throw new MetadataEngineError(
              'METADATA_LIMIT_REACHED',
              `An object cannot have more than ${MAX_METADATA_FIELDS_PER_OBJECT} fields`,
            );
          }

          const field = await fields.save(
            fields.create({
              workspaceId: scope.workspaceId,
              objectId,
              universalId: input.universalId,
              name: input.name,
              label: input.label,
              dataType: input.dataType,
              description: input.description ?? null,
              constraints: input.constraints,
              origin: input.origin,
              version: 1,
            }),
          );
          await this.incrementObjectVersion(manager, object);

          return field;
        }),
    );
  }

  async getField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataFieldDefinition | null> {
    return await this.withManager(transaction, (manager) =>
      manager.getRepository(MetadataFieldEntity).findOneBy({
        workspaceId: scope.workspaceId,
        objectId,
        id: fieldId,
      }),
    );
  }

  async listFields(
    scope: MetadataScope,
    objectId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataFieldDefinition[]> {
    return await this.withManager(
      transaction,
      'REPEATABLE READ',
      async (manager) => {
        await this.assertObjectExists(manager, scope, objectId);

        return await manager.getRepository(MetadataFieldEntity).find({
          where: { workspaceId: scope.workspaceId, objectId },
          order: { name: 'ASC', id: 'ASC' },
        });
      },
    );
  }

  async updateField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    expectedVersion: number,
    patch: UpdateFieldInput,
    transaction?: MetadataTransaction,
  ): Promise<MetadataFieldDefinition> {
    return await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const object = await this.lockObject(
            manager,
            scope.workspaceId,
            objectId,
          );
          const field = await this.lockField(
            manager,
            scope.workspaceId,
            objectId,
            fieldId,
          );
          this.assertVersion(field.version, expectedVersion);
          Object.assign(field, this.definedProperties(patch));
          field.version += 1;
          const savedField = await manager
            .getRepository(MetadataFieldEntity)
            .save(field);
          await this.incrementObjectVersion(manager, object);

          return savedField;
        }),
    );
  }

  async deleteField(
    scope: MetadataScope,
    objectId: string,
    fieldId: string,
    expectedVersion: number,
    transaction?: MetadataTransaction,
  ): Promise<void> {
    await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const object = await this.lockObject(
            manager,
            scope.workspaceId,
            objectId,
          );
          const field = await this.lockField(
            manager,
            scope.workspaceId,
            objectId,
            fieldId,
          );
          this.assertVersion(field.version, expectedVersion);
          await manager.getRepository(MetadataFieldEntity).remove(field);
          await this.incrementObjectVersion(manager, object);
        }),
    );
  }

  async createRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    input: CreateRelationRecord,
    transaction?: MetadataTransaction,
  ): Promise<MetadataRelationDefinition> {
    return await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const [source, target] = await this.lockObjects(
            manager,
            scope.workspaceId,
            [sourceObjectId, input.targetObjectId],
          );
          const sourceRelationCount = await this.countRelationsForObject(
            manager,
            scope.workspaceId,
            source.id,
          );

          if (sourceRelationCount >= MAX_METADATA_RELATIONS_PER_OBJECT) {
            throw new MetadataEngineError(
              'METADATA_LIMIT_REACHED',
              `An object cannot have more than ${MAX_METADATA_RELATIONS_PER_OBJECT} relations`,
            );
          }

          if (target.id !== source.id) {
            const targetRelationCount = await this.countRelationsForObject(
              manager,
              scope.workspaceId,
              target.id,
            );

            if (targetRelationCount >= MAX_METADATA_RELATIONS_PER_OBJECT) {
              throw new MetadataEngineError(
                'METADATA_LIMIT_REACHED',
                `An object cannot have more than ${MAX_METADATA_RELATIONS_PER_OBJECT} relations`,
              );
            }
          }

          const relations = manager.getRepository(MetadataRelationEntity);
          const relation = await relations.save(
            relations.create({
              workspaceId: scope.workspaceId,
              sourceObjectId,
              targetObjectId: input.targetObjectId,
              universalId: input.universalId,
              sourceName: input.sourceName,
              targetName: input.targetName,
              cardinality: input.cardinality,
              required: input.required,
              onDelete: input.onDelete,
              origin: input.origin,
              version: 1,
            }),
          );
          await this.incrementObjectVersion(manager, source);

          if (target.id !== source.id) {
            await this.incrementObjectVersion(manager, target);
          }

          return relation;
        }),
    );
  }

  async getRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    relationId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataRelationDefinition | null> {
    return await this.withManager(transaction, (manager) =>
      manager.getRepository(MetadataRelationEntity).findOneBy({
        workspaceId: scope.workspaceId,
        sourceObjectId,
        id: relationId,
      }),
    );
  }

  async listRelations(
    scope: MetadataScope,
    objectId: string,
    transaction?: MetadataTransaction,
  ): Promise<MetadataRelationDefinition[]> {
    return await this.withManager(
      transaction,
      'REPEATABLE READ',
      async (manager) => {
        await this.assertObjectExists(manager, scope, objectId);

        return await manager
          .getRepository(MetadataRelationEntity)
          .createQueryBuilder('relation')
          .where('relation.workspaceId = :workspaceId', {
            workspaceId: scope.workspaceId,
          })
          .andWhere(
            '(relation.sourceObjectId = :objectId OR relation.targetObjectId = :objectId)',
            { objectId },
          )
          .orderBy('relation.id', 'ASC')
          .getMany();
      },
    );
  }

  async updateRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    relationId: string,
    expectedVersion: number,
    patch: UpdateRelationInput,
    transaction?: MetadataTransaction,
  ): Promise<MetadataRelationDefinition> {
    return await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const existing = await manager
            .getRepository(MetadataRelationEntity)
            .findOneBy({
              workspaceId: scope.workspaceId,
              sourceObjectId,
              id: relationId,
            });

          if (!existing) {
            throw new MetadataEngineError(
              'NOT_FOUND',
              'Relation metadata was not found',
            );
          }

          const [source, target] = await this.lockObjects(
            manager,
            scope.workspaceId,
            [sourceObjectId, existing.targetObjectId],
          );
          const relation = await this.lockRelation(
            manager,
            scope.workspaceId,
            sourceObjectId,
            relationId,
          );
          this.assertVersion(relation.version, expectedVersion);
          const resultingRequired = patch.required ?? relation.required;
          const resultingOnDelete = patch.onDelete ?? relation.onDelete;

          if (resultingRequired && resultingOnDelete === 'SET_NULL') {
            throw new MetadataEngineError(
              'INVALID_INPUT',
              'A required relation cannot use SET_NULL',
            );
          }

          Object.assign(relation, this.definedProperties(patch));
          relation.version += 1;
          const savedRelation = await manager
            .getRepository(MetadataRelationEntity)
            .save(relation);
          await this.incrementObjectVersion(manager, source);

          if (relation.targetObjectId !== source.id) {
            await this.incrementObjectVersion(manager, target);
          }

          return savedRelation;
        }),
    );
  }

  async deleteRelation(
    scope: MetadataScope,
    sourceObjectId: string,
    relationId: string,
    expectedVersion: number,
    transaction?: MetadataTransaction,
  ): Promise<void> {
    await this.withPersistenceErrors(
      async () =>
        await this.withManager(transaction, async (manager) => {
          const existing = await manager
            .getRepository(MetadataRelationEntity)
            .findOneBy({
              workspaceId: scope.workspaceId,
              sourceObjectId,
              id: relationId,
            });

          if (!existing) {
            throw new MetadataEngineError(
              'NOT_FOUND',
              'Relation metadata was not found',
            );
          }

          const [source, target] = await this.lockObjects(
            manager,
            scope.workspaceId,
            [sourceObjectId, existing.targetObjectId],
          );
          const relation = await this.lockRelation(
            manager,
            scope.workspaceId,
            sourceObjectId,
            relationId,
          );
          this.assertVersion(relation.version, expectedVersion);
          await manager.getRepository(MetadataRelationEntity).remove(relation);
          await this.incrementObjectVersion(manager, source);

          if (relation.targetObjectId !== source.id) {
            await this.incrementObjectVersion(manager, target);
          }
        }),
    );
  }

  private async loadObjectsWithChildren(
    manager: EntityManager,
    scope: MetadataScope,
    objects: MetadataObjectEntity[],
  ): Promise<MetadataObjectWithChildren[]> {
    if (objects.length === 0) {
      return [];
    }

    const objectIds = objects.map(({ id }) => id);
    const [fields, relations] = await Promise.all([
      manager.getRepository(MetadataFieldEntity).find({
        where: { workspaceId: scope.workspaceId, objectId: In(objectIds) },
        order: { objectId: 'ASC', name: 'ASC', id: 'ASC' },
      }),
      manager
        .getRepository(MetadataRelationEntity)
        .createQueryBuilder('relation')
        .where('relation.workspaceId = :workspaceId', {
          workspaceId: scope.workspaceId,
        })
        .andWhere(
          '(relation.sourceObjectId IN (:...objectIds) OR relation.targetObjectId IN (:...objectIds))',
          { objectIds },
        )
        .orderBy('relation.id', 'ASC')
        .getMany(),
    ]);

    return objects.map((object) => ({
      ...object,
      fields: fields.filter((field) => field.objectId === object.id),
      relations: relations.filter(
        (relation) =>
          relation.sourceObjectId === object.id ||
          relation.targetObjectId === object.id,
      ),
    }));
  }

  private async withManager<T>(
    transaction: MetadataTransaction | undefined,
    workOrIsolation: ((manager: EntityManager) => Promise<T>) | string,
    maybeWork?: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    const isolation =
      typeof workOrIsolation === 'string' ? workOrIsolation : 'READ COMMITTED';
    const work =
      typeof workOrIsolation === 'string' ? maybeWork : workOrIsolation;
    if (!work) {
      throw new MetadataEngineError(
        'PERSISTENCE_CONFLICT',
        'Metadata persistence operation is missing',
      );
    }
    if (transaction) {
      return await work(getPostgresMetadataManager(transaction));
    }
    return await this.dataSource.transaction(
      isolation as 'READ COMMITTED' | 'REPEATABLE READ',
      work,
    );
  }

  private async countRelationsForObject(
    manager: EntityManager,
    workspaceId: string,
    objectId: string,
  ): Promise<number> {
    return await manager
      .getRepository(MetadataRelationEntity)
      .createQueryBuilder('relation')
      .where('relation.workspaceId = :workspaceId', { workspaceId })
      .andWhere(
        '(relation.sourceObjectId = :objectId OR relation.targetObjectId = :objectId)',
        { objectId },
      )
      .getCount();
  }

  private async lockObjects(
    manager: EntityManager,
    workspaceId: string,
    objectIds: string[],
  ): Promise<[MetadataObjectEntity, MetadataObjectEntity]> {
    const uniqueIds = [...new Set(objectIds)].sort();
    const locked: MetadataObjectEntity[] = [];

    for (const objectId of uniqueIds) {
      locked.push(await this.lockObject(manager, workspaceId, objectId));
    }

    const source = locked.find((object) => object.id === objectIds[0]);
    const target = locked.find((object) => object.id === objectIds[1]);

    if (!source || !target) {
      throw new MetadataEngineError(
        'NOT_FOUND',
        'Object metadata was not found',
      );
    }

    return [source, target];
  }

  private async lockObject(
    manager: EntityManager,
    workspaceId: string,
    objectId: string,
  ): Promise<MetadataObjectEntity> {
    const object = await manager
      .getRepository(MetadataObjectEntity)
      .createQueryBuilder('object')
      .setLock('pessimistic_write')
      .where('object.workspaceId = :workspaceId', { workspaceId })
      .andWhere('object.id = :objectId', { objectId })
      .getOne();

    if (!object) {
      throw new MetadataEngineError(
        'NOT_FOUND',
        'Object metadata was not found',
      );
    }

    return object;
  }

  private async lockField(
    manager: EntityManager,
    workspaceId: string,
    objectId: string,
    fieldId: string,
  ): Promise<MetadataFieldEntity> {
    const field = await manager
      .getRepository(MetadataFieldEntity)
      .createQueryBuilder('field')
      .setLock('pessimistic_write')
      .where('field.workspaceId = :workspaceId', { workspaceId })
      .andWhere('field.objectId = :objectId', { objectId })
      .andWhere('field.id = :fieldId', { fieldId })
      .getOne();

    if (!field) {
      throw new MetadataEngineError(
        'NOT_FOUND',
        'Field metadata was not found',
      );
    }

    return field;
  }

  private async lockRelation(
    manager: EntityManager,
    workspaceId: string,
    sourceObjectId: string,
    relationId: string,
  ): Promise<MetadataRelationEntity> {
    const relation = await manager
      .getRepository(MetadataRelationEntity)
      .createQueryBuilder('relation')
      .setLock('pessimistic_write')
      .where('relation.workspaceId = :workspaceId', { workspaceId })
      .andWhere('relation.sourceObjectId = :sourceObjectId', {
        sourceObjectId,
      })
      .andWhere('relation.id = :relationId', { relationId })
      .getOne();

    if (!relation) {
      throw new MetadataEngineError(
        'NOT_FOUND',
        'Relation metadata was not found',
      );
    }

    return relation;
  }

  private async assertObjectExists(
    manager: EntityManager,
    scope: MetadataScope,
    objectId: string,
  ): Promise<void> {
    const object = await manager
      .getRepository(MetadataObjectEntity)
      .findOneBy({ workspaceId: scope.workspaceId, id: objectId });

    if (!object) {
      throw new MetadataEngineError(
        'NOT_FOUND',
        'Object metadata was not found',
      );
    }
  }

  private async incrementObjectVersion(
    manager: EntityManager,
    object: MetadataObjectEntity,
  ): Promise<void> {
    object.version += 1;
    await manager.getRepository(MetadataObjectEntity).save(object);
  }

  private assertVersion(actual: number, expected: number): void {
    if (actual !== expected) {
      throw new MetadataEngineError(
        'STALE_VERSION',
        `Metadata version ${expected} is stale; current version is ${actual}`,
      );
    }
  }

  private definedProperties<T extends object>(patch: T): Partial<T> {
    return Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as Partial<T>;
  }

  private async withPersistenceErrors<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof MetadataEngineError) {
        throw error;
      }

      const code = this.getPostgresErrorCode(error);

      if (code === '23505') {
        throw new MetadataEngineError(
          'NAME_CONFLICT',
          'A metadata name or universal identifier already exists in this workspace',
          { cause: error },
        );
      }

      if (code === '23503') {
        throw new MetadataEngineError(
          'METADATA_REFERENCED',
          'Metadata is still referenced by another definition',
          { cause: error },
        );
      }

      throw error;
    }
  }

  private getPostgresErrorCode(error: unknown): string | undefined {
    if (!(error instanceof QueryFailedError)) {
      return undefined;
    }

    return (error.driverError as { code?: string }).code;
  }
}
