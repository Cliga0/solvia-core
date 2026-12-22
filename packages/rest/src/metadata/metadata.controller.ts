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
  MetadataEngine,
  MetadataEngineError,
  MetadataEngineErrorCode,
} from '@solvia/metadata-engine';

import { OptionalAuthenticationSessionGuard } from '../authentication/authentication-session.guard';
import { MetadataWorkspaceScopeGuard } from './metadata-workspace-scope.guard';

const METADATA_ERROR_STATUS: Record<MetadataEngineErrorCode, number> = {
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  NAME_CONFLICT: 409,
  STALE_VERSION: 409,
  SYSTEM_METADATA_PROTECTED: 403,
  METADATA_REFERENCED: 409,
  METADATA_LIMIT_REACHED: 409,
  PERSISTENCE_CONFLICT: 409,
  FORBIDDEN: 403,
  AUTHORIZATION_UNAVAILABLE: 503,
};

type MetadataPrincipalRequest = { workspacePrincipal?: unknown };

@Controller({ path: 'metadata/workspaces/:workspaceId', version: '1' })
@UseGuards(OptionalAuthenticationSessionGuard, MetadataWorkspaceScopeGuard)
export class MetadataController {
  constructor(
    @Inject(MetadataEngine) private readonly metadataEngine: MetadataEngine,
  ) {}

  @Get('objects')
  async listObjects(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('after') after?: string,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.listObjects(
        { workspaceId },
        { limit: limit ?? 50, ...(after ? { after } : {}) },
        request.workspacePrincipal,
      ),
    );
  }

  @Post('objects')
  async createObject(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() body: unknown,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.createObject(
        { workspaceId },
        body,
        request.workspacePrincipal,
      ),
    );
  }

  @Get('objects/:objectId')
  async getObject(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.getObject(
        { workspaceId },
        objectId,
        request.workspacePrincipal,
      ),
    );
  }

  @Patch('objects/:objectId')
  async updateObject(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
    @Body() body: unknown,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.updateObject(
        { workspaceId },
        objectId,
        expectedVersion,
        body,
        request.workspacePrincipal,
      ),
    );
  }

  @Delete('objects/:objectId')
  async deleteObject(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
  ) {
    await this.invoke(() =>
      this.metadataEngine.deleteObject(
        { workspaceId },
        objectId,
        expectedVersion,
        request.workspacePrincipal,
      ),
    );

    return { deleted: true };
  }

  @Get('objects/:objectId/fields')
  async listFields(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.listFields(
        { workspaceId },
        objectId,
        request.workspacePrincipal,
      ),
    );
  }

  @Post('objects/:objectId/fields')
  async createField(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Body() body: unknown,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.createField(
        { workspaceId },
        objectId,
        body,
        request.workspacePrincipal,
      ),
    );
  }

  @Patch('objects/:objectId/fields/:fieldId')
  async updateField(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Param('fieldId', ParseUUIDPipe) fieldId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
    @Body() body: unknown,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.updateField(
        { workspaceId },
        objectId,
        fieldId,
        expectedVersion,
        body,
        request.workspacePrincipal,
      ),
    );
  }

  @Delete('objects/:objectId/fields/:fieldId')
  async deleteField(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Param('fieldId', ParseUUIDPipe) fieldId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
  ) {
    await this.invoke(() =>
      this.metadataEngine.deleteField(
        { workspaceId },
        objectId,
        fieldId,
        expectedVersion,
        request.workspacePrincipal,
      ),
    );

    return { deleted: true };
  }

  @Get('objects/:objectId/relations')
  async listRelations(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.listRelations(
        { workspaceId },
        objectId,
        request.workspacePrincipal,
      ),
    );
  }

  @Post('objects/:objectId/relations')
  async createRelation(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Body() body: unknown,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.createRelation(
        { workspaceId },
        objectId,
        body,
        request.workspacePrincipal,
      ),
    );
  }

  @Patch('objects/:objectId/relations/:relationId')
  async updateRelation(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Param('relationId', ParseUUIDPipe) relationId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
    @Body() body: unknown,
  ) {
    return await this.invoke(() =>
      this.metadataEngine.updateRelation(
        { workspaceId },
        objectId,
        relationId,
        expectedVersion,
        body,
        request.workspacePrincipal,
      ),
    );
  }

  @Delete('objects/:objectId/relations/:relationId')
  async deleteRelation(
    @Req() request: MetadataPrincipalRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Param('relationId', ParseUUIDPipe) relationId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
  ) {
    await this.invoke(() =>
      this.metadataEngine.deleteRelation(
        { workspaceId },
        objectId,
        relationId,
        expectedVersion,
        request.workspacePrincipal,
      ),
    );

    return { deleted: true };
  }

  private async invoke<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof MetadataEngineError) {
        const status = METADATA_ERROR_STATUS[error.code];

        throw new HttpException(
          {
            statusCode: status,
            code: error.code,
            message: error.message,
          },
          status,
        );
      }

      throw error;
    }
  }
}
