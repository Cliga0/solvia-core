import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  RecordEngine,
  RecordEngineError,
  RecordEngineErrorCode,
  RecordExecutionContext,
  RecordAggregateRequest,
  RecordBulkDeleteItem,
  RecordBulkUpdateItem,
  RecordRelationSelection,
} from '@solvia/record-engine';
import { type AuthenticatedPrincipal } from '@solvia/identity-access';

import { MetadataWorkspaceScopeGuard } from '../metadata/metadata-workspace-scope.guard';
import { OptionalAuthenticationSessionGuard } from '../authentication/authentication-session.guard';

type RecordRequest = {
  workspacePrincipal?: AuthenticatedPrincipal;
};

const RECORD_ERROR_STATUS: Record<RecordEngineErrorCode, number> = {
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  CONFLICT: 409,
  VERSION_CONFLICT: 409,
  UNIQUE_CONFLICT: 409,
  INVALID_RELATION: 409,
  RELATION_RESTRICTED: 409,
  UNSUPPORTED_DELETE_POLICY: 409,
  SCHEMA_CHANGED: 409,
  SCHEMA_MIGRATION_REQUIRED: 409,
  INVALID_METADATA: 409,
  PERSISTENCE_ERROR: 500,
};

@Controller({
  path: 'records/workspaces/:workspaceId/objects/:objectId/records',
  version: '1',
})
@UseGuards(OptionalAuthenticationSessionGuard, MetadataWorkspaceScopeGuard)
export class RecordController {
  constructor(
    @Inject(RecordEngine) private readonly recordEngine: RecordEngine,
  ) {}

  @Post()
  async create(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Body() body: unknown,
  ) {
    return await this.invoke(() =>
      this.recordEngine.create(
        this.context(request, workspaceId),
        objectId,
        body,
      ),
    );
  }

  @Post('bulk')
  async bulkCreate(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Body() body: unknown,
  ) {
    const records = arrayProperty(body, 'records');
    return await this.invoke(() =>
      this.recordEngine.bulkCreate(
        this.context(request, workspaceId),
        objectId,
        records,
      ),
    );
  }

  @Patch('bulk')
  async bulkUpdate(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Body() body: unknown,
  ) {
    const items = arrayProperty(body, 'items') as RecordBulkUpdateItem[];
    return await this.invoke(() =>
      this.recordEngine.bulkUpdate(
        this.context(request, workspaceId),
        objectId,
        items,
      ),
    );
  }

  @Delete('bulk')
  async bulkDelete(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Body() body: unknown,
  ) {
    const items = arrayProperty(body, 'items') as RecordBulkDeleteItem[];
    return await this.invoke(() =>
      this.recordEngine.bulkDelete(
        this.context(request, workspaceId),
        objectId,
        items,
        'soft',
      ),
    );
  }

  @Get()
  async find(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('after') after?: string,
    @Query('filter') filter?: string,
    @Query('sort') sort?: string,
    @Query('fields') fields?: string,
  ) {
    return await this.invoke(() =>
      this.recordEngine.find(this.context(request, workspaceId), objectId, {
        ...(limit === undefined ? {} : { limit }),
        ...(after === undefined ? {} : { after }),
        ...(filter === undefined ? {} : { filter: parseFilter(filter) }),
        ...(sort === undefined ? {} : { sort: parseSort(sort) }),
        ...(fields === undefined ? {} : { fields: parseFields(fields) }),
      }),
    );
  }

  @Get('aggregate')
  async aggregate(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Query('query') query: string,
  ) {
    return await this.invoke(() =>
      this.recordEngine.aggregate(
        this.context(request, workspaceId),
        objectId,
        parseAggregateRequest(query),
      ),
    );
  }

  @Get(':recordId')
  async get(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Query('fields') fields?: string,
    @Query('includeRelations') includeRelations?: string,
    @Query('relations') relations?: string,
  ) {
    if (
      includeRelations !== undefined &&
      includeRelations !== 'true' &&
      includeRelations !== 'false'
    ) {
      throw new HttpException(
        {
          statusCode: 400,
          code: 'INVALID_INPUT',
          message: 'includeRelations must be true or false',
        },
        400,
      );
    }
    return await this.invoke(() =>
      this.recordEngine.get(
        this.context(request, workspaceId),
        objectId,
        recordId,
        {
          ...(fields === undefined ? {} : { fields: parseFields(fields) }),
          includeRelations:
            relations === undefined
              ? includeRelations === 'true'
              : parseRelationSelection(relations),
        },
      ),
    );
  }

  @Patch(':recordId')
  async update(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
    @Body() body: unknown,
  ) {
    return await this.invoke(() =>
      this.recordEngine.update(
        this.context(request, workspaceId),
        objectId,
        recordId,
        expectedVersion,
        body,
      ),
    );
  }

  @Delete(':recordId')
  async delete(
    @Req() request: RecordRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
  ) {
    await this.invoke(() =>
      this.recordEngine.delete(
        this.context(request, workspaceId),
        objectId,
        recordId,
        expectedVersion,
        'soft',
      ),
    );
    return { deleted: true, mode: 'soft' };
  }

  private context(
    request: RecordRequest,
    workspaceId: string,
  ): RecordExecutionContext {
    const principal = request.workspacePrincipal;
    return {
      workspaceId,
      principal,
      ...(principal ? { actorId: principal.accountId } : {}),
    };
  }

  private async invoke<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof RecordEngineError) {
        const status = RECORD_ERROR_STATUS[error.code];
        throw new HttpException(
          { statusCode: status, code: error.code, message: error.message },
          status,
        );
      }
      throw error;
    }
  }
}

function parseFilter(value: string): Record<string, unknown> {
  if (value.length > 16_384) {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'filter is too large',
      },
      400,
    );
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      throw new Error('filter');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'filter must be a JSON object',
      },
      400,
    );
  }
}

function parseSort(value: string): {
  field: string;
  direction: 'ASC' | 'DESC';
} {
  const [field, rawDirection = 'ASC', extra] = value.split(':');
  const direction = rawDirection.toUpperCase();
  if (
    !field ||
    extra !== undefined ||
    (direction !== 'ASC' && direction !== 'DESC')
  ) {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'sort must use field:ASC or field:DESC',
      },
      400,
    );
  }
  return { field, direction };
}

function parseFields(value: string): string[] {
  if (value.length > 8_000) {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'fields is too large',
      },
      400,
    );
  }
  return value
    .split(',')
    .map((field) => field.trim())
    .filter(Boolean);
}

function arrayProperty(value: unknown, property: string): unknown[] {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).length !== 1 ||
    !Object.prototype.hasOwnProperty.call(value, property) ||
    !Array.isArray((value as Record<string, unknown>)[property])
  ) {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: `${property} must be an array`,
      },
      400,
    );
  }
  return (value as Record<string, unknown>)[property] as unknown[];
}

function parseAggregateRequest(value: string): RecordAggregateRequest {
  if (value.length > 16_384) {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'aggregate query is too large',
      },
      400,
    );
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      throw new Error('aggregate');
    }
    return parsed as RecordAggregateRequest;
  } catch {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'aggregate query must be a JSON object',
      },
      400,
    );
  }
}

function parseRelationSelection(value: string): RecordRelationSelection {
  if (value.length > 8_000) {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'relations is too large',
      },
      400,
    );
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      throw new Error('relations');
    }
    return parsed as RecordRelationSelection;
  } catch {
    throw new HttpException(
      {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'relations must be a JSON object',
      },
      400,
    );
  }
}
