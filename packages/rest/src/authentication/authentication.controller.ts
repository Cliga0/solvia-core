import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import {
  AccountLifecycleService,
  AuthenticationService,
  AuthenticatedPrincipal,
  IssuedSession,
} from '@solvia/identity-access';
import { z } from 'zod';

import { AuthenticationSessionGuard } from './authentication-session.guard';

type AuthenticatedRequest = {
  socket?: { remoteAddress?: string };
  authenticatedPrincipal?: AuthenticatedPrincipal;
};

type HeaderResponse = { setHeader(name: string, value: string): void };

const loginSchema = z
  .object({
    email: z.string().email().max(320),
    password: z.string().min(1).max(1024),
  })
  .strict();
const refreshSchema = z
  .object({
    refreshToken: z.string().regex(/^solvia\.refresh\.v1\.[A-Za-z0-9_-]{43}$/),
  })
  .strict();
const passwordChangeSchema = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: z.string().min(12).max(1024),
  })
  .strict();
const registrationSchema = z
  .object({
    email: z.string().email().max(320),
    password: z.string().min(12).max(1024),
  })
  .strict();
const emailSchema = z.object({ email: z.string().email().max(320) }).strict();
const emailVerificationSchema = z
  .object({ token: z.string().min(1).max(128) })
  .strict();
const passwordResetSchema = z
  .object({
    token: z.string().min(1).max(128),
    newPassword: z.string().min(12).max(1024),
  })
  .strict();

@Controller({ path: 'auth', version: '1' })
export class AuthenticationController {
  constructor(
    private readonly authentication: AuthenticationService,
    private readonly accountLifecycle: AccountLifecycleService,
  ) {}

  @Post('accounts')
  async registerAccount(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: HeaderResponse,
  ): Promise<{ accepted: true; deliveryConfirmed: false }> {
    const input = parse(registrationSchema, body);
    response.setHeader('Cache-Control', 'no-store');
    await this.accountLifecycle.registerAccount({
      ...input,
      remoteAddress: request.socket?.remoteAddress ?? '',
    });
    return lifecycleAcknowledgement();
  }

  @Post('email-verifications')
  async verifyEmail(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: HeaderResponse,
  ): Promise<{ verified: true }> {
    const input = parse(emailVerificationSchema, body);
    response.setHeader('Cache-Control', 'no-store');
    await this.accountLifecycle.verifyEmail({
      ...input,
      remoteAddress: request.socket?.remoteAddress ?? '',
    });
    return { verified: true };
  }

  @Post('email-verifications/resend')
  async resendEmailVerification(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: HeaderResponse,
  ): Promise<{ accepted: true; deliveryConfirmed: false }> {
    const input = parse(emailSchema, body);
    response.setHeader('Cache-Control', 'no-store');
    await this.accountLifecycle.resendEmailVerification({
      ...input,
      remoteAddress: request.socket?.remoteAddress ?? '',
    });
    return lifecycleAcknowledgement();
  }

  @Post('password-resets')
  async requestPasswordReset(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: HeaderResponse,
  ): Promise<{ accepted: true; deliveryConfirmed: false }> {
    const input = parse(emailSchema, body);
    response.setHeader('Cache-Control', 'no-store');
    await this.accountLifecycle.requestPasswordReset({
      ...input,
      remoteAddress: request.socket?.remoteAddress ?? '',
    });
    return lifecycleAcknowledgement();
  }

  @Post('password-resets/complete')
  async completePasswordReset(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: HeaderResponse,
  ): Promise<{ reset: true; sessionsRevoked: true }> {
    const input = parse(passwordResetSchema, body);
    response.setHeader('Cache-Control', 'no-store');
    await this.accountLifecycle.completePasswordReset({
      ...input,
      remoteAddress: request.socket?.remoteAddress ?? '',
    });
    return { reset: true, sessionsRevoked: true };
  }

  @Post('sessions')
  async login(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: HeaderResponse,
  ): Promise<IssuedSession> {
    const input = parse(loginSchema, body);
    response.setHeader('Cache-Control', 'no-store');
    return await this.authentication.authenticateWithPassword({
      ...input,
      ...(request.socket?.remoteAddress
        ? { remoteAddress: request.socket.remoteAddress }
        : {}),
    });
  }

  @Post('sessions/refresh')
  async refresh(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: HeaderResponse,
  ): Promise<IssuedSession> {
    const input = parse(refreshSchema, body);
    response.setHeader('Cache-Control', 'no-store');
    return await this.authentication.refreshSession(input.refreshToken);
  }

  @Post('sessions/logout')
  @UseGuards(AuthenticationSessionGuard)
  async logout(
    @Req() request: AuthenticatedRequest,
  ): Promise<{ revoked: true }> {
    const principal = requirePrincipal(request);
    await this.authentication.revokeSession(principal, principal.sessionId);
    return { revoked: true };
  }

  @Get('sessions/current')
  @UseGuards(AuthenticationSessionGuard)
  current(@Req() request: AuthenticatedRequest) {
    const principal = requirePrincipal(request);
    return {
      actorType: principal.actorType,
      accountId: principal.accountId,
      sessionId: principal.sessionId,
      authenticationMethod: principal.authenticationMethod,
      authenticatedAt: principal.authenticatedAt,
      sessionVersion: principal.sessionVersion,
    };
  }

  @Get('sessions')
  @UseGuards(AuthenticationSessionGuard)
  async sessions(@Req() request: AuthenticatedRequest) {
    return await this.authentication.listSessions(requirePrincipal(request));
  }

  @Delete('sessions')
  @UseGuards(AuthenticationSessionGuard)
  async revokeAll(@Req() request: AuthenticatedRequest) {
    return {
      revoked: await this.authentication.revokeAllSessions(
        requirePrincipal(request),
      ),
    };
  }

  @Delete('sessions/:sessionId')
  @UseGuards(AuthenticationSessionGuard)
  async revokeOne(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
  ): Promise<{ revoked: true }> {
    await this.authentication.revokeListedSession(
      requirePrincipal(request),
      sessionId,
    );
    return { revoked: true };
  }

  @Post('password')
  @UseGuards(AuthenticationSessionGuard)
  async changePassword(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ): Promise<{ changed: true; sessionsRevoked: true }> {
    const input = parse(passwordChangeSchema, body);
    await this.authentication.changePassword(
      requirePrincipal(request),
      input.currentPassword,
      input.newPassword,
    );
    return { changed: true, sessionsRevoked: true };
  }
}

function lifecycleAcknowledgement(): {
  accepted: true;
  deliveryConfirmed: false;
} {
  return { accepted: true, deliveryConfirmed: false };
}

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'INVALID_INPUT',
      message: 'Request body is invalid',
    });
  }
  return result.data;
}

function requirePrincipal(
  request: AuthenticatedRequest,
): AuthenticatedPrincipal {
  if (!request.authenticatedPrincipal) {
    throw new UnauthorizedException({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      message: 'A valid bearer session is required',
    });
  }
  return request.authenticatedPrincipal;
}
