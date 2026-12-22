import { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { parseEnvironment } from '@solvia/shared';

import { createApplication } from './main';

describe('API application startup', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApplication(parseEnvironment({ NODE_ENV: 'test' }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('initializes without connecting to PostgreSQL or Redis', () => {
    expect(app).toBeDefined();
  });

  it('does not expose authentication routes when authentication is disabled', async () => {
    await request(app.getHttpServer())
      .post('/v1/auth/sessions')
      .send({
        email: 'person@example.test',
        password: 'some password',
      })
      .expect(404);
  });

  it('serves the health status over REST', async () => {
    const response = await request(app.getHttpServer())
      .get('/health')
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'solvia-core',
    });
  });

  it('serves the same health service through GraphQL Yoga', async () => {
    const response = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query: '{ health { status service timestamp } }',
      })
      .expect(200);

    expect(response.body.errors).toBeUndefined();
    expect(response.body.data?.health).toMatchObject({
      status: 'ok',
      service: 'solvia-core',
    });
  });
});
