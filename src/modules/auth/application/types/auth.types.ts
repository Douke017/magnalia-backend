export interface VerifiedIdentity {
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly hostedDomain?: string;
  readonly fullName?: string;
}

export interface AuthenticatedTeacher {
  readonly id: string;
  readonly sessionTokenHash: string;
}

export interface AuthStartResult {
  readonly redirectUrl: string;
  readonly state: string;
  readonly cookieState: string;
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
  | 'teacher_access_denied';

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
