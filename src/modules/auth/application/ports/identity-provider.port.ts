import type { VerifiedIdentity } from '../types/auth.types.js';

export const IDENTITY_PROVIDER_PORT = Symbol('IDENTITY_PROVIDER_PORT');

export interface AuthorizationRequestParams {
  readonly state: string;
  readonly nonce: string;
  readonly allowedDomain: string;
}

export class InvalidIdentityError extends Error {
  readonly reasonCode: string;

  constructor(reasonCode: string) {
    super('Identidad invalida');
    this.name = 'InvalidIdentityError';
    this.reasonCode = reasonCode;
  }
}

export interface IIdentityProvider {
  buildAuthorizationUrl(params: AuthorizationRequestParams): string;
  exchangeCodeAndVerifyIdentity(
    code: string,
    expectedNonce: string,
  ): Promise<VerifiedIdentity>;
}
