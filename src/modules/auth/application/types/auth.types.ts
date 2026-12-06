export interface VerifiedIdentity {
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly hostedDomain?: string;
  readonly fullName?: string;
}

export interface AuthenticatedDocente {
  readonly id: string;
  readonly sesionTokenHash: string;
}

export interface AuthStartResult {
  readonly redirectUrl: string;
  readonly state: string;
  readonly stateTtlMs: number;
}

export interface AuthCallbackInput {
  readonly code?: string;
  readonly state?: string;
  readonly cookieState?: string;
  readonly providerError?: string;
  readonly existingSessionToken?: string;
}

export interface AuthCallbackSuccess {
  readonly sessionToken: string;
  readonly sessionMaxAgeMs: number;
}

export type AuthCallbackFailureKind =
  | 'invalid_identity'
  | 'provider_unavailable'
  | 'forbidden_domain'
  | 'forbidden_docente';

export type AuthCallbackOutcome =
  | {
      readonly ok: true;
      readonly session: AuthCallbackSuccess;
    }
  | {
      readonly ok: false;
      readonly kind: AuthCallbackFailureKind;
      readonly reasonCode: string;
    };
