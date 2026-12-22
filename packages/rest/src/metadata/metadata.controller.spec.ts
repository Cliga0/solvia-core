import { Module, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MetadataEngine } from '@solvia/metadata-engine';
import request from 'supertest';

import {
  METADATA_ENVIRONMENT,
  MetadataWorkspaceScopeGuard,
} from './metadata-workspace-scope.guard';
import { MetadataController } from './metadata.controller';

const workspaceId = 'f3030f09-6e68-4c2c-b6d6-0a4d5f71d050';
const objectDefinition = {
  id: '81c68d3d-6804-42c7-9547-07442bb12f41',
  workspaceId,
  universalId: null,
  name: 'product',
  label: 'Product',
  description: null,
  origin: 'custom',
  version: 1,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  fields: [],
  relations: [],
};

describe('MetadataController', () => {
  let app: Awaited<ReturnType<typeof NestFactory.create>>;
  const metadataEngine = {
    createObject: jest.fn().mockResolvedValue(objectDefinition),
  };

  @Module({
    controllers: [MetadataController],
    providers: [
      { provide: MetadataEngine, useValue: metadataEngine },
      {
        provide: METADATA_ENVIRONMENT,
        useValue: { NODE_ENV: 'development' },
      },
      MetadataWorkspaceScopeGuard,
    ],
  })
  class TestMetadataApiModule {}

  beforeAll(async () => {
    app = await NestFactory.create(TestMetadataApiModule, { logger: false });
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    metadataEngine.createObject.mockClear();
  });

  it('requires a workspace scope selector in development', async () => {
    await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .send({ name: 'product', label: 'Product' })
      .expect(401);
  });

  it('does not trust forwarded loopback headers for the development scope', async () => {
    await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .set('x-solvia-dev-workspace', workspaceId)
      .set('x-forwarded-for', '127.0.0.1')
      .send({ name: 'product', label: 'Product' })
      .expect(401);
  });

  it('routes object creation through the Metadata Engine', async () => {
    await request(app.getHttpServer())
      .post(`/v1/metadata/workspaces/${workspaceId}/objects`)
      .set('x-solvia-dev-workspace', workspaceId)
      .send({ name: 'product', label: 'Product' })
      .expect(201)
      .expect(({ body }) => {
        expect(body.name).toBe('product');
      });

    expect(metadataEngine.createObject).toHaveBeenCalledWith(
      { workspaceId },
      { name: 'product', label: 'Product' },
      { workspaceId },
    );
  });
});
