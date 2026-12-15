import type { AccessRole } from '../../../../common/constants/app.constants.js';

export const AUTH_REPOSITORY_PORT = Symbol('AUTH_REPOSITORY_PORT');

export interface ActiveSessionRecord {
  readonly sessionId: string;
  readonly teacherId: string;
  readonly accessRole: AccessRole;
}

export interface ConfirmTeacherSignInInput {
  readonly universityEmail: string;
  readonly googleSub: string;
  readonly existingSessionTokenHash?: string;
  readonly newSessionId: string;
  readonly newSessionTokenHash: string;
  readonly nowIso: string;
  readonly expiresAtIso: string;
}

export type ConfirmTeacherSignInResult =
  | { readonly ok: true; readonly teacherId: string }
  | {
      readonly ok: false;
      readonly reason:
        | 'teacher_authorization_missing'
        | 'identity_subject_mismatch';
    };

export interface IAuthRepository {
  createOAuthState(status: string, nonce: string, expiresAtIso: string): Promise<void>;
  consumeOAuthState(status: string, nowIso: string): Promise<{ nonce: string } | null>;
  confirmTeacherSignIn(
    input: ConfirmTeacherSignInInput,
  ): Promise<ConfirmTeacherSignInResult>;
  findActiveSessionByTokenHash(
    tokenHash: string,
    nowIso: string,
  ): Promise<ActiveSessionRecord | null>;
  revokeSessionByTokenHash(tokenHash: string, nowIso: string): Promise<boolean>;
}
