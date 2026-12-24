import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { AUTH_COOKIE_SETTINGS, REFRESH_COOKIE, type AuthCookieSettings } from '../../../platform/auth-guards/auth-cookies';
import { assertCsrf } from '../../../platform/auth-guards/csrf';
import { Public } from '../../../platform/auth-guards/decorators';
import { ProblemException } from '../../../platform/http/problem.exception';
import { CAPTCHA_VERIFIER, type CaptchaVerifier } from '../application/ports/captcha-verifier.port';
import { AcceptInvite } from '../application/use-cases/accept-invite.use-case';
import { PasskeySignIn } from '../application/use-cases/passkeys.use-cases';
import { RefreshSession } from '../application/use-cases/refresh-session.use-case';
import type { IssuedSession } from '../application/use-cases/session-issuer';
import { SignIn } from '../application/use-cases/sign-in.use-case';
import { SignOut } from '../application/use-cases/sign-out.use-case';
import {
  AcceptedInviteDto,
  AuthConfigDto,
  AcceptInviteDto,
  InviteTokenParamDto,
  RefreshDto,
  SessionDto,
  SignInDto,
} from './identity.schemas';
import { CaptchaGuard } from './captcha.guard';
import { PasskeyCeremonyDto, PasskeySignInDto } from './passkey.schemas';
import { clearSessionCookies, setSessionCookies } from './session-cookies';

type TokenSource = { kind: 'body' | 'cookie'; token: string } | null;

@ApiTags('auth')
@Public()
@UseGuards(ThrottlerGuard)
@Controller('auth')
export class AuthController {
  constructor(
    private readonly signIn: SignIn,
    private readonly refresh: RefreshSession,
    private readonly signOut: SignOut,
    private readonly acceptInvite: AcceptInvite,
    private readonly passkeySignIn: PasskeySignIn,
    @Inject(AUTH_COOKIE_SETTINGS) private readonly cookies: AuthCookieSettings,
    @Inject(CAPTCHA_VERIFIER) private readonly captcha: CaptchaVerifier,
  ) {}

  @Get('config')
  @ZodResponse({ status: 200, type: AuthConfigDto, description: 'Public settings for the sign-in and invite forms' })
  getConfig(): AuthConfigDto {
    return { turnstileSiteKey: this.captcha.siteKey };
  }

  @Post('sign-in')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CaptchaGuard)
  @ZodResponse({ status: 200, type: SessionDto, description: 'Signed in. Web: Set-Cookie; mobile: tokens in the body.' })
  async postSignIn(@Body() body: SignInDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionDto> {
    const session = await this.signIn.execute({ email: body.email, password: body.password, deviceLabel: body.deviceLabel, ip: req.ip });
    return this.respond(session, body.client, res);
  }

  // No CAPTCHA: a passkey needs the user's device and its biometric/PIN, which bots do not have.
  @Post('passkey/options')
  @HttpCode(HttpStatus.OK)
  @ZodResponse({ status: 200, type: PasskeyCeremonyDto, description: 'Options for navigator.credentials.get() (usernameless)' })
  postPasskeyOptions(): Promise<PasskeyCeremonyDto> {
    return this.passkeySignIn.begin();
  }

  @Post('passkey')
  @HttpCode(HttpStatus.OK)
  @ZodResponse({ status: 200, type: SessionDto, description: 'Signed in with a passkey. 401 PASSKEY_INVALID otherwise.' })
  async postPasskeySignIn(@Body() body: PasskeySignInDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionDto> {
    const session = await this.passkeySignIn.finish({ challengeId: body.challengeId, response: body.response, deviceLabel: body.deviceLabel, ip: req.ip });
    return this.respond(session, body.client, res);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiCookieAuth()
  @ZodResponse({ status: 200, type: SessionDto, description: 'Rotated. The old refresh token is now invalid.' })
  async postRefresh(@Body() body: RefreshDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionDto> {
    const source = this.refreshToken(body, req);
    if (!source) throw new ProblemException(401, 'SESSION_INVALID', 'No refresh token');
    try {
      const session = await this.refresh.execute({ refreshToken: source.token, ip: req.ip });
      return this.respond(session, source.kind === 'body' ? 'mobile' : 'web', res);
    } catch (error) {
      if (source.kind === 'cookie') clearSessionCookies(res, this.cookies);
      throw error;
    }
  }

  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth()
  @ApiNoContentResponse({ description: 'Session ended (idempotent)' })
  async postSignOut(@Body() body: RefreshDto, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const source = this.refreshToken(body, req);
    if (source) await this.signOut.execute({ refreshToken: source.token, ip: req.ip });
    clearSessionCookies(res, this.cookies);
  }

  @Post('invites/:token/accept')
  @UseGuards(CaptchaGuard)
  @ZodResponse({ status: 201, type: AcceptedInviteDto, description: 'Account created; sign in next' })
  async postAcceptInvite(@Param() params: InviteTokenParamDto, @Body() body: AcceptInviteDto, @Req() req: Request): Promise<AcceptedInviteDto> {
    return this.acceptInvite.execute({ token: params.token, displayName: body.displayName, password: body.password, ip: req.ip });
  }

  /** Body token (mobile) wins; the cookie (web) also needs the CSRF header. */
  private refreshToken(body: RefreshDto, req: Request): TokenSource {
    if (body.refreshToken) return { kind: 'body', token: body.refreshToken };
    const cookie: unknown = req.cookies?.[REFRESH_COOKIE];
    if (typeof cookie !== 'string' || cookie === '') return null;
    assertCsrf(req);
    return { kind: 'cookie', token: cookie };
  }

  private respond(session: IssuedSession, client: 'web' | 'mobile', res: Response): SessionDto {
    const times = {
      accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
      refreshTokenExpiresAt: session.refreshTokenExpiresAt.toISOString(),
    };
    if (client === 'mobile') return { ...times, accessToken: session.accessToken, refreshToken: session.refreshToken };
    setSessionCookies(res, session, this.cookies);
    return times;
  }
}
