import { createHash } from 'node:crypto';

import {
  MetadataFieldDefinition,
  MetadataObjectWithChildren,
  MetadataRelationDefinition,
  MetadataSchemaSnapshot,
} from '@solvia/metadata-engine';
import { RecordEngineError } from '@solvia/record-engine';
import { EntityManager, QueryFailedError } from 'typeorm';

const RECORD_SCHEMA = 'solvia_records';

export function objectRecordTableName(objectId: string): string {
  return `r_${objectId.replace(/-/g, '')}`;
}

export function relationRecordTableName(relationId: string): string {
  return `l_${relationId.replace(/-/g, '')}`;
}

export function fieldColumnName(fieldId: string): string {
  return `f_${fieldId.replace(/-/g, '')}`;
}

export function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function table(schema: string, name: string): string {
  return `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function hashName(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function fieldType(field: MetadataFieldDefinition): string {
  switch (field.dataType) {
    case 'TEXT':
    case 'ENUM':
      return 'text';
    case 'NUMBER':
      return 'double precision';
    case 'BOOLEAN':
      return 'boolean';
    case 'DATE':
      return 'date';
    case 'DATETIME':
      return 'timestamptz';
    case 'UUID':
      return 'uuid';
    case 'JSON':
      return 'jsonb';
    default:
      throw new RecordEngineError(
        'INVALID_METADATA',
        `Unsupported metadata type ${(field as MetadataFieldDefinition).dataType}`,
      );
  }
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function defaultSql(field: MetadataFieldDefinition): string | null {
  if (field.constraints.defaultValue === undefined) {
    return null;
  }
  const value = field.constraints.defaultValue;

  switch (field.dataType) {
    case 'TEXT':
    case 'ENUM':
      if (typeof value !== 'string') {
        break;
      }
      return sqlString(value);
    case 'NUMBER':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        break;
      }
      return String(value);
    case 'BOOLEAN':
      if (typeof value !== 'boolean') {
        break;
      }
      return value ? 'TRUE' : 'FALSE';
    case 'DATE':
      if (typeof value !== 'string') {
        break;
      }
      return `${sqlString(value)}::date`;
    case 'DATETIME':
      if (typeof value !== 'string') {
        break;
      }
      return `${sqlString(value)}::timestamptz`;
    case 'UUID':
      if (typeof value !== 'string') {
        break;
      }
      return `${sqlString(value)}::uuid`;
    case 'JSON':
      return `${sqlString(JSON.stringify(value))}::jsonb`;
    default:
      break;
  }

  throw new RecordEngineError(
    'INVALID_METADATA',
    `Default value does not match field ${field.name}`,
  );
}

function fieldConstraintNames(fieldId: string): string[] {
  const hash = hashName(fieldId);
  return [
    `ckr_${hash}_text_min`,
    `ckr_${hash}_text_max`,
    `ckr_${hash}_number_min`,
    `ckr_${hash}_number_max`,
    `ckr_${hash}_enum`,
  ];
}

function uniqueIndexName(fieldId: string): string {
  return `uir_${hashName(fieldId)}`;
}

function checkDefinitions(
  field: MetadataFieldDefinition,
): Array<{ name: string; expression: string }> {
  const column = quoteIdentifier(fieldColumnName(field.id));
  const constraints = field.constraints;
  const checks: Array<{ name: string; expression: string }> = [];
  const names = fieldConstraintNames(field.id);

  if (constraints.minLength !== undefined) {
    if (field.dataType !== 'TEXT') {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'minLength only applies to TEXT fields',
      );
    }
    checks.push({
      name: names[0],
      expression: `${column} IS NULL OR char_length(${column}) >= ${constraints.minLength}`,
    });
  }
  if (constraints.maxLength !== undefined) {
    if (field.dataType !== 'TEXT') {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'maxLength only applies to TEXT fields',
      );
    }
    checks.push({
      name: names[1],
      expression: `${column} IS NULL OR char_length(${column}) <= ${constraints.maxLength}`,
    });
  }
  if (constraints.minimum !== undefined) {
    if (field.dataType !== 'NUMBER') {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'minimum only applies to NUMBER fields',
      );
    }
    checks.push({
      name: names[2],
      expression: `${column} IS NULL OR ${column} >= ${constraints.minimum}`,
    });
  }
  if (constraints.maximum !== undefined) {
    if (field.dataType !== 'NUMBER') {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'maximum only applies to NUMBER fields',
      );
    }
    checks.push({
      name: names[3],
      expression: `${column} IS NULL OR ${column} <= ${constraints.maximum}`,
    });
  }
  if (constraints.allowedValues !== undefined) {
    if (field.dataType !== 'ENUM' || constraints.allowedValues.length === 0) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'allowedValues only applies to non-empty ENUM fields',
      );
    }
    const values = constraints.allowedValues.map(sqlString).join(', ');
    checks.push({
      name: names[4],
      expression: `${column} IS NULL OR ${column} IN (${values})`,
    });
  }

  return checks;
}

type FieldState = Pick<
  MetadataFieldDefinition,
  'id' | 'dataType' | 'constraints'
>;

export class PostgresRecordSchemaManager {
  async ensureObjectTables(
    manager: EntityManager,
    workspaceId: string,
    objects: MetadataObjectWithChildren[],
  ): Promise<Map<string, string>> {
    const tables = new Map<string, string>();
    for (const object of [...objects].sort((left, right) =>
      left.id.localeCompare(right.id),
    )) {
      tables.set(
        object.id,
        await this.ensureObjectTable(manager, workspaceId, object),
      );
    }
    return tables;
  }

  async ensureObjectTable(
    manager: EntityManager,
    workspaceId: string,
    object: MetadataObjectWithChildren,
  ): Promise<string> {
    const tableName = objectRecordTableName(object.id);
    const fields = object.fields
      .filter((field) => field.origin === 'custom')
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(({ id, dataType, constraints }) => ({ id, dataType, constraints }));
    const hash = fingerprint(fields);

    let previous = (await manager.query(
      `SELECT "fingerprint", "fields" FROM ${table(RECORD_SCHEMA, 'record_schema_state')} WHERE "workspace_id" = $1 AND "object_id" = $2`,
      [workspaceId, object.id],
    )) as Array<{ fingerprint: string; fields: FieldState[] }>;
    if (previous[0]?.fingerprint.trim() === hash) {
      return tableName;
    }

    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`solvia-record-object:${object.id}`],
    );
    previous = (await manager.query(
      `SELECT "fingerprint", "fields" FROM ${table(RECORD_SCHEMA, 'record_schema_state')} WHERE "workspace_id" = $1 AND "object_id" = $2`,
      [workspaceId, object.id],
    )) as Array<{ fingerprint: string; fields: FieldState[] }>;
    if (previous[0]?.fingerprint.trim() === hash) {
      return tableName;
    }

    await manager.query('CREATE SCHEMA IF NOT EXISTS "solvia_records"');
    const recordTable = table(RECORD_SCHEMA, tableName);
    await manager.query(`
      CREATE TABLE IF NOT EXISTS ${recordTable} (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "workspace_id" uuid NOT NULL,
        "version" integer NOT NULL DEFAULT 1 CHECK ("version" > 0),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz,
        PRIMARY KEY ("workspace_id", "id")
      )
    `);

    const oldFields = new Map(
      (previous[0]?.fields ?? []).map((field) => [field.id, field]),
    );
    const currentIds = new Set(fields.map((field) => field.id));
    for (const oldField of oldFields.values()) {
      if (!currentIds.has(oldField.id)) {
        await this.dropFieldConstraints(manager, recordTable, oldField.id);
        const retiredColumn = quoteIdentifier(fieldColumnName(oldField.id));
        await manager.query(
          `ALTER TABLE ${recordTable} ALTER COLUMN ${retiredColumn} DROP NOT NULL`,
        );
        await manager.query(
          `ALTER TABLE ${recordTable} ALTER COLUMN ${retiredColumn} DROP DEFAULT`,
        );
      }
    }

    for (const field of object.fields.filter(
      (candidate) => candidate.origin === 'custom',
    )) {
      const oldField = oldFields.get(field.id);
      if (oldField && oldField.dataType !== field.dataType) {
        throw new RecordEngineError(
          'SCHEMA_MIGRATION_REQUIRED',
          `Changing the type of field ${field.name} requires a reviewed data migration`,
        );
      }
      const changed =
        !oldField ||
        canonical(oldField.constraints) !== canonical(field.constraints);
      await this.ensureFieldColumn(manager, recordTable, field);
      if (changed) {
        try {
          await this.dropFieldConstraints(manager, recordTable, field.id);
          await this.createFieldConstraints(manager, recordTable, field);
        } catch (error) {
          this.rethrowSchemaConstraintError(
            error,
            `Existing records conflict with the changed constraints for field ${field.name}; a reviewed migration is required`,
          );
        }
      }
    }

    await manager.query(
      `INSERT INTO ${table(RECORD_SCHEMA, 'record_schema_state')} ("workspace_id", "object_id", "table_name", "fingerprint", "fields", "updated_at") VALUES ($1, $2, $3, $4, $5::jsonb, now()) ON CONFLICT ("workspace_id", "object_id") DO UPDATE SET "table_name" = EXCLUDED."table_name", "fingerprint" = EXCLUDED."fingerprint", "fields" = EXCLUDED."fields", "updated_at" = now()`,
      [workspaceId, object.id, tableName, hash, JSON.stringify(fields)],
    );

    return tableName;
  }

  async ensureRelationTable(
    manager: EntityManager,
    workspaceId: string,
    relation: MetadataRelationDefinition,
    snapshot: MetadataSchemaSnapshot,
  ): Promise<string> {
    const source = snapshot.objects.find(
      (object) => object.id === relation.sourceObjectId,
    );
    const target = snapshot.objects.find(
      (object) => object.id === relation.targetObjectId,
    );
    if (!source || !target) {
      throw new RecordEngineError(
        'INVALID_METADATA',
        'Relation endpoints are missing from the schema snapshot',
      );
    }

    const sourceTableName = await this.ensureObjectTable(
      manager,
      workspaceId,
      source,
    );
    const targetTableName =
      source.id === target.id
        ? sourceTableName
        : await this.ensureObjectTable(manager, workspaceId, target);
    const relationTableName = relationRecordTableName(relation.id);
    const relationTable = table(RECORD_SCHEMA, relationTableName);
    const relationFingerprint = fingerprint({
      sourceObjectId: relation.sourceObjectId,
      targetObjectId: relation.targetObjectId,
      cardinality: relation.cardinality,
    });

    let previous = (await manager.query(
      `SELECT "fingerprint" FROM ${table(RECORD_SCHEMA, 'record_relation_schema_state')} WHERE "workspace_id" = $1 AND "relation_id" = $2`,
      [workspaceId, relation.id],
    )) as Array<{ fingerprint: string }>;
    if (previous[0]?.fingerprint.trim() === relationFingerprint) {
      return relationTableName;
    }

    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`solvia-record-relation:${relation.id}`],
    );
    previous = (await manager.query(
      `SELECT "fingerprint" FROM ${table(RECORD_SCHEMA, 'record_relation_schema_state')} WHERE "workspace_id" = $1 AND "relation_id" = $2`,
      [workspaceId, relation.id],
    )) as Array<{ fingerprint: string }>;
    if (previous[0]?.fingerprint.trim() === relationFingerprint) {
      return relationTableName;
    }

    await manager.query(`
      CREATE TABLE IF NOT EXISTS ${relationTable} (
        "workspace_id" uuid NOT NULL,
        "source_record_id" uuid NOT NULL,
        "target_record_id" uuid NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("workspace_id", "source_record_id", "target_record_id"),
        CONSTRAINT ${quoteIdentifier(`fl_${hashName(`${relation.id}:source`)}`)}
          FOREIGN KEY ("workspace_id", "source_record_id")
          REFERENCES ${table(RECORD_SCHEMA, sourceTableName)} ("workspace_id", "id") ON DELETE RESTRICT,
        CONSTRAINT ${quoteIdentifier(`fl_${hashName(`${relation.id}:target`)}`)}
          FOREIGN KEY ("workspace_id", "target_record_id")
          REFERENCES ${table(RECORD_SCHEMA, targetTableName)} ("workspace_id", "id") ON DELETE RESTRICT
      )
    `);
    await manager.query(
      `CREATE INDEX IF NOT EXISTS ${quoteIdentifier(`il_${hashName(`${relation.id}:target`)}`)} ON ${relationTable} ("workspace_id", "target_record_id", "source_record_id")`,
    );

    const sourceUnique =
      relation.cardinality === 'ONE_TO_ONE' ||
      relation.cardinality === 'MANY_TO_ONE';
    const targetUnique =
      relation.cardinality === 'ONE_TO_ONE' ||
      relation.cardinality === 'ONE_TO_MANY';
    const sourceIndex = `iul_${hashName(`${relation.id}:source-unique`)}`;
    const targetIndex = `iul_${hashName(`${relation.id}:target-unique`)}`;
    try {
      if (sourceUnique) {
        await manager.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS ${quoteIdentifier(sourceIndex)} ON ${relationTable} ("workspace_id", "source_record_id")`,
        );
      } else {
        await manager.query(
          `DROP INDEX IF EXISTS ${table(RECORD_SCHEMA, sourceIndex)}`,
        );
      }
      if (targetUnique) {
        await manager.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS ${quoteIdentifier(targetIndex)} ON ${relationTable} ("workspace_id", "target_record_id")`,
        );
      } else {
        await manager.query(
          `DROP INDEX IF EXISTS ${table(RECORD_SCHEMA, targetIndex)}`,
        );
      }
    } catch (error) {
      this.rethrowSchemaConstraintError(
        error,
        'Existing relation data conflicts with the new cardinality; a reviewed migration is required',
      );
    }

    if (previous[0]?.fingerprint.trim() !== relationFingerprint) {
      await manager.query(
        `INSERT INTO ${table(RECORD_SCHEMA, 'record_relation_schema_state')} ("workspace_id", "relation_id", "table_name", "fingerprint", "source_object_id", "target_object_id", "updated_at") VALUES ($1, $2, $3, $4, $5, $6, now()) ON CONFLICT ("workspace_id", "relation_id") DO UPDATE SET "table_name" = EXCLUDED."table_name", "fingerprint" = EXCLUDED."fingerprint", "source_object_id" = EXCLUDED."source_object_id", "target_object_id" = EXCLUDED."target_object_id", "updated_at" = now()`,
        [
          workspaceId,
          relation.id,
          relationTableName,
          relationFingerprint,
          relation.sourceObjectId,
          relation.targetObjectId,
        ],
      );
    }

    return relationTableName;
  }

  private async ensureFieldColumn(
    manager: EntityManager,
    recordTable: string,
    field: MetadataFieldDefinition,
  ): Promise<void> {
    const columnName = fieldColumnName(field.id);
    const column = quoteIdentifier(columnName);
    const tableName = recordTableNameFromSql(recordTable);
    const exists = await manager.query(
      'SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = $3',
      [RECORD_SCHEMA, tableName, columnName],
    );
    const defaultValue = defaultSql(field);
    const required = field.constraints.required;

    if (exists.length === 0) {
      if (required && defaultValue === null) {
        const hasRows = (await manager.query(
          `SELECT EXISTS (SELECT 1 FROM ${recordTable} LIMIT 1) AS "has_rows"`,
        )) as Array<{ has_rows: boolean }>;
        if (hasRows[0]?.has_rows) {
          throw new RecordEngineError(
            'SCHEMA_MIGRATION_REQUIRED',
            `Required field ${field.name} needs a default or an explicit backfill before records exist`,
          );
        }
      }
      await manager.query(
        `ALTER TABLE ${recordTable} ADD COLUMN ${column} ${fieldType(field)}${required ? ' NOT NULL' : ''}${defaultValue === null ? '' : ` DEFAULT ${defaultValue}`}`,
      );
    } else {
      if (defaultValue === null) {
        await manager.query(
          `ALTER TABLE ${recordTable} ALTER COLUMN ${column} DROP DEFAULT`,
        );
      } else {
        await manager.query(
          `ALTER TABLE ${recordTable} ALTER COLUMN ${column} SET DEFAULT ${defaultValue}`,
        );
      }

      if (required) {
        const nullRows = (await manager.query(
          `SELECT EXISTS (SELECT 1 FROM ${recordTable} WHERE ${column} IS NULL LIMIT 1) AS "has_nulls"`,
        )) as Array<{ has_nulls: boolean }>;
        if (nullRows[0]?.has_nulls) {
          throw new RecordEngineError(
            'SCHEMA_MIGRATION_REQUIRED',
            `Required field ${field.name} has existing null records and needs a backfill`,
          );
        }
        await manager.query(
          `ALTER TABLE ${recordTable} ALTER COLUMN ${column} SET NOT NULL`,
        );
      } else {
        await manager.query(
          `ALTER TABLE ${recordTable} ALTER COLUMN ${column} DROP NOT NULL`,
        );
      }
    }
  }

  private async dropFieldConstraints(
    manager: EntityManager,
    recordTable: string,
    fieldId: string,
  ): Promise<void> {
    for (const name of fieldConstraintNames(fieldId)) {
      await manager.query(
        `ALTER TABLE ${recordTable} DROP CONSTRAINT IF EXISTS ${quoteIdentifier(name)}`,
      );
    }
    await manager.query(
      `DROP INDEX IF EXISTS ${table(RECORD_SCHEMA, uniqueIndexName(fieldId))}`,
    );
  }

  private async createFieldConstraints(
    manager: EntityManager,
    recordTable: string,
    field: MetadataFieldDefinition,
  ): Promise<void> {
    if (field.constraints.unique) {
      await manager.query(
        `CREATE UNIQUE INDEX ${quoteIdentifier(uniqueIndexName(field.id))} ON ${recordTable} ("workspace_id", ${quoteIdentifier(fieldColumnName(field.id))})`,
      );
    }
    for (const check of checkDefinitions(field)) {
      await manager.query(
        `ALTER TABLE ${recordTable} ADD CONSTRAINT ${quoteIdentifier(check.name)} CHECK (${check.expression})`,
      );
    }
  }

  private rethrowSchemaConstraintError(error: unknown, message: string): never {
    const code =
      error instanceof QueryFailedError
        ? (error.driverError as { code?: string }).code
        : undefined;
    if (code === '23505' || code === '23514') {
      throw new RecordEngineError('SCHEMA_MIGRATION_REQUIRED', message, {
        cause: error,
      });
    }
    throw error;
  }
}

function recordTableNameFromSql(qualifiedTableName: string): string {
  const match = /^"solvia_records"\."([a-z0-9_]+)"$/.exec(qualifiedTableName);
  if (!match) {
    throw new RecordEngineError(
      'PERSISTENCE_ERROR',
      'Unexpected internal record table name',
    );
  }
  return match[1];
}
