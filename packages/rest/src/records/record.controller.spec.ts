import { INestApplication, Module, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RecordEngine, RecordEngineError } from '@solvia/record-engine';
import request from 'supertest';

import {
  MetadataWorkspaceScopeGuard,
  METADATA_ENVIRONMENT,
} from '../metadata/metadata-workspace-scope.guard';
import { RecordController } from './record.controller';

const workspaceId = 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050';
const objectId = '81c68d3d-6804-42c7-9547-07442bb12f41';
const record = {
  id: 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0',
  workspaceId,
  objectId,
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  deletedAt: null,
  data: { title: 'Example' },
};

const recordEngine = {
  create: jest.fn().mockResolvedValue(record),
  bulkCreate: jest.fn().mockResolvedValue({ affected: 1, records: [record] }),
  find: jest.fn().mockResolvedValue({ items: [record], nextCursor: null }),
  aggregate: jest.fn().mockResolvedValue({ groups: [] }),
  get: jest.fn().mockResolvedValue(record),
  update: jest.fn().mockResolvedValue({ ...record, version: 2 }),
  bulkUpdate: jest.fn().mockResolvedValue({ affected: 1, records: [record] }),
  bulkDelete: jest
    .fn()
    .mockResolvedValue({ affected: 1, recordIds: [record.id] }),
  delete: jest.fn().mockResolvedValue(undefined),
};

@Module({
  controllers: [RecordController],
  providers: [
    MetadataWorkspaceScopeGuard,
    { provide: METADATA_ENVIRONMENT, useValue: { NODE_ENV: 'development' } },
    { provide: RecordEngine, useValue: recordEngine },
  ],
})
class RecordControllerTestModule {}

describe('RecordController HTTP adapter', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(RecordControllerTestModule, {
      logger: false,
    });
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    recordEngine.create.mockResolvedValue(record);
    recordEngine.find.mockResolvedValue({ items: [record], nextCursor: null });
    recordEngine.get.mockResolvedValue(record);
    recordEngine.update.mockResolvedValue({ ...record, version: 2 });
  });

  it('routes create, list, get, update and soft delete to the shared use cases', async () => {
    const base = `/v1/records/workspaces/${workspaceId}/objects/${objectId}/records`;
    const executionContext = {
      workspaceId,
      principal: { workspaceId },
    };

    await request(app.getHttpServer())
      .post(base)
      .set('x-solvia-dev-workspace', workspaceId)
      .send({ data: { title: 'Example' } })
      .expect(201);
    await request(app.getHttpServer())
      .get(base)
      .set('x-solvia-dev-workspace', workspaceId)
      .query({ limit: 10, sort: 'title:ASC' })
      .expect(200);
    await request(app.getHttpServer())
      .get(`${base}/${record.id}`)
      .set('x-solvia-dev-workspace', workspaceId)
      .query({ includeRelations: 'true' })
      .expect(200);
    const nestedRelations = { category: { products: true } };
    await request(app.getHttpServer())
      .get(`${base}/${record.id}`)
      .set('x-solvia-dev-workspace', workspaceId)
      .query({ relations: JSON.stringify(nestedRelations) })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`${base}/${record.id}`)
      .set('x-solvia-dev-workspace', workspaceId)
      .query({ expectedVersion: 1 })
      .send({ data: { title: 'Changed' } })
      .expect(200);
    await request(app.getHttpServer())
      .delete(`${base}/${record.id}`)
      .set('x-solvia-dev-workspace', workspaceId)
      .query({ expectedVersion: 1 })
      .expect(200, { deleted: true, mode: 'soft' });

    expect(recordEngine.create).toHaveBeenCalledWith(
      executionContext,
      objectId,
      { data: { title: 'Example' } },
    );
    expect(recordEngine.find).toHaveBeenCalledWith(executionContext, objectId, {
      limit: 10,
      sort: { field: 'title', direction: 'ASC' },
    });
    expect(recordEngine.get).toHaveBeenLastCalledWith(
      executionContext,
      objectId,
      record.id,
      { fields: undefined, includeRelations: nestedRelations },
    );
    expect(recordEngine.update).toHaveBeenCalledWith(
      executionContext,
      objectId,
      record.id,
      1,
      { data: { title: 'Changed' } },
    );
    expect(recordEngine.delete).toHaveBeenCalledWith(
      executionContext,
      objectId,
      record.id,
      1,
      'soft',
    );
  });

  it('routes aggregation and bulk mutations through the shared Record Engine contracts', async () => {
    const base = `/v1/records/workspaces/${workspaceId}/objects/${objectId}/records`;
    const header = { 'x-solvia-dev-workspace': workspaceId };
    const aggregateQuery = {
      operations: [{ operation: 'COUNT', as: 'count' }],
    };
    await request(app.getHttpServer())
      .get(`${base}/aggregate`)
      .set(header)
      .query({ query: JSON.stringify(aggregateQuery) })
      .expect(200);
    await request(app.getHttpServer())
      .post(`${base}/bulk`)
      .set(header)
      .send({ records: [{ data: { title: 'One' } }] })
      .expect(201);
    await request(app.getHttpServer())
      .patch(`${base}/bulk`)
      .set(header)
      .send({
        items: [
          {
            recordId: record.id,
            expectedVersion: 1,
            input: { data: { title: 'Updated' } },
          },
        ],
      })
      .expect(200);
    await request(app.getHttpServer())
      .delete(`${base}/bulk`)
      .set(header)
      .send({ items: [{ recordId: record.id, expectedVersion: 1 }] })
      .expect(200);

    const executionContext = {
      workspaceId,
      principal: { workspaceId },
    };
    expect(recordEngine.aggregate).toHaveBeenCalledWith(
      executionContext,
      objectId,
      aggregateQuery,
    );
    expect(recordEngine.bulkCreate).toHaveBeenCalledWith(
      executionContext,
      objectId,
      [{ data: { title: 'One' } }],
    );
    expect(recordEngine.bulkUpdate).toHaveBeenCalledWith(
      executionContext,
      objectId,
      [
        {
          recordId: record.id,
          expectedVersion: 1,
          input: { data: { title: 'Updated' } },
        },
      ],
    );
    expect(recordEngine.bulkDelete).toHaveBeenCalledWith(
      executionContext,
      objectId,
      [{ recordId: record.id, expectedVersion: 1 }],
      'soft',
    );
  });

  it('fails closed when the development workspace selector is absent or mismatched', async () => {
    const base = `/v1/records/workspaces/${workspaceId}/objects/${objectId}/records`;

    await request(app.getHttpServer()).get(base).expect(401);
    await request(app.getHttpServer())
      .get(base)
      .set('x-solvia-dev-workspace', 'ca154d4a-9766-4c6a-bb42-a7b9020b9ed0')
      .expect(401);
    expect(recordEngine.find).not.toHaveBeenCalled();
  });

  it('maps domain validation errors to structured HTTP responses', async () => {
    const base = `/v1/records/workspaces/${workspaceId}/objects/${objectId}/records`;
    recordEngine.create.mockRejectedValueOnce(
      new RecordEngineError('INVALID_INPUT', 'Invalid test field'),
    );

    const response = await request(app.getHttpServer())
      .post(base)
      .set('x-solvia-dev-workspace', workspaceId)
      .send({ data: { invalid: true } })
      .expect(400);
    expect(response.body).toMatchObject({
      statusCode: 400,
      code: 'INVALID_INPUT',
      message: 'Invalid test field',
    });
  });
});
