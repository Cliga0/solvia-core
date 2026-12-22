import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  ForbiddenException,
  Get,
  UseGuards,
} from '@nestjs/common';
import {
  AuthorizationEngine,
  authorizationRelationshipSchema,
  createHumanAuthorizationPrincipal,
  policySchema,
  roleAssignmentSchema,
  roleSchema,
  type AuthorizationPrincipal,
  type AuthorizationScope,
} from '@solvia/authorization';
import {
  isTrustedAuthenticatedPrincipal,
  type AuthenticatedPrincipal,
} from '@solvia/identity-access';
import { z } from 'zod';

import { AuthenticationSessionGuard } from '../authentication/authentication-session.guard';
import { MetadataWorkspaceScopeGuard } from '../metadata/metadata-workspace-scope.guard';

type AuthorizationRequest = {
  workspacePrincipal?: AuthenticatedPrincipal;
};

const createRoleSchema = roleSchema.omit({ scope: true, version: true });
const updateRoleSchema = roleSchema.pick({
  name: true,
  status: true,
  permissions: true,
});
const createAssignmentSchema = roleAssignmentSchema
  .omit({ scope: true, version: true, roleId: true, status: true })
  .extend({
    validFrom: z.coerce.date().nullable(),
    validUntil: z.coerce.date().nullable(),
  });
const createPolicySchema = policySchema
  .omit({ scope: true, revision: true, status: true })
  .extend({
    validFrom: z.coerce.date().nullable(),
    validUntil: z.coerce.date().nullable(),
  });
const createRelationshipSchema = authorizationRelationshipSchema
  .omit({ status: true, version: true })
  .extend({
    resource: authorizationRelationshipSchema.shape.resource
      .pick({ type: true, id: true })
      .strict(),
    validFrom: z.coerce.date().nullable(),
    validUntil: z.coerce.date().nullable(),
  });

@Controller({ path: 'authorization/workspaces/:workspaceId', version: '1' })
@UseGuards(AuthenticationSessionGuard, MetadataWorkspaceScopeGuard)
export class AuthorizationController {
  constructor(private readonly authorization: AuthorizationEngine) {}

  @Get('snapshot')
  async getSnapshot(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
  ) {
    const principal = requirePrincipal(request, workspaceId);
    return await this.authorization.getScopeSnapshot(principal, {
      kind: 'WORKSPACE',
      workspaceId,
    });
  }

  @Post('roles')
  async createRole(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() body: unknown,
  ) {
    const principal = requirePrincipal(request, workspaceId);
    const role = parse(createRoleSchema, body);
    return await this.authorization.createRole(principal, {
      ...role,
      scope: workspaceScope(workspaceId),
    });
  }

  @Patch('roles/:roleId')
  async updateRole(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
    @Body() body: unknown,
  ) {
    const principal = requirePrincipal(request, workspaceId);
    const role = parse(updateRoleSchema, body);
    return await this.authorization.updateRole(
      principal,
      {
        ...role,
        id: roleId,
        scope: workspaceScope(workspaceId),
        version: expectedVersion + 1,
      },
      expectedVersion,
    );
  }

  @Post('roles/:roleId/assignments')
  async assignRole(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @Body() body: unknown,
  ) {
    const principal = requirePrincipal(request, workspaceId);
    const assignment = parse(createAssignmentSchema, body);
    return await this.authorization.assignRole(principal, {
      ...assignment,
      roleId,
      scope: workspaceScope(workspaceId),
      status: 'ACTIVE',
    });
  }

  @Delete('assignments/:assignmentId')
  async revokeAssignment(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
  ): Promise<{ revoked: true }> {
    const principal = requirePrincipal(request, workspaceId);
    await this.authorization.revokeAssignment(
      principal,
      assignmentId,
      workspaceScope(workspaceId),
      expectedVersion,
    );
    return { revoked: true };
  }

  @Post('policies')
  async createDraftPolicy(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() body: unknown,
  ): Promise<{ created: true }> {
    const principal = requirePrincipal(request, workspaceId);
    const policy = parse(createPolicySchema, body);
    await this.authorization.createDraftPolicy(principal, {
      ...policy,
      scope: workspaceScope(workspaceId),
      status: 'DRAFT',
    });
    return { created: true };
  }

  @Post('policies/:policyId/activate')
  async activatePolicy(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('policyId', ParseUUIDPipe) policyId: string,
    @Query('expectedRevision', ParseIntPipe) expectedRevision: number,
  ): Promise<{ revision: number }> {
    const principal = requirePrincipal(request, workspaceId);
    const revision = await this.authorization.activatePolicy(
      principal,
      policyId,
      workspaceScope(workspaceId),
      expectedRevision,
    );
    return { revision };
  }

  @Post('policies/:policyId/deactivate')
  async disablePolicy(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('policyId', ParseUUIDPipe) policyId: string,
    @Query('expectedRevision', ParseIntPipe) expectedRevision: number,
  ): Promise<{ revision: number }> {
    const principal = requirePrincipal(request, workspaceId);
    const revision = await this.authorization.disablePolicy(
      principal,
      policyId,
      workspaceScope(workspaceId),
      expectedRevision,
    );
    return { revision };
  }

  @Post('relationships')
  async createRelationship(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() body: unknown,
  ): Promise<{ created: true }> {
    const principal = requirePrincipal(request, workspaceId);
    const relationship = parse(createRelationshipSchema, body);
    await this.authorization.createRelationship(principal, {
      ...relationship,
      resource: {
        ...relationship.resource,
        scope: workspaceScope(workspaceId),
      },
      status: 'ACTIVE',
      version: 1,
    });
    return { created: true };
  }

  @Delete('relationships/:relationshipId')
  async revokeRelationship(
    @Req() request: AuthorizationRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('relationshipId', ParseUUIDPipe) relationshipId: string,
    @Query('expectedVersion', ParseIntPipe) expectedVersion: number,
  ): Promise<{ revoked: true }> {
    const principal = requirePrincipal(request, workspaceId);
    await this.authorization.revokeRelationship(
      principal,
      relationshipId,
      workspaceScope(workspaceId),
      expectedVersion,
    );
    return { revoked: true };
  }
}

function requirePrincipal(
  request: AuthorizationRequest,
  workspaceId: string,
): AuthorizationPrincipal {
  const principal = request.workspacePrincipal;
  if (!isTrustedAuthenticatedPrincipal(principal)) {
    throw new UnauthorizedException('A verified workspace session is required');
  }
  if (principal.workspaceId !== workspaceId) {
    throw new ForbiddenException(
      'Workspace scope does not match the principal',
    );
  }
  return createHumanAuthorizationPrincipal(principal);
}

function workspaceScope(workspaceId: string): AuthorizationScope {
  return { kind: 'WORKSPACE', workspaceId };
}

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'INVALID_INPUT',
      message: 'Authorization request body is invalid',
    });
  }
  return result.data;
}
