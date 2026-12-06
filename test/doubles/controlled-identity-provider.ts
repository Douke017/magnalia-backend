import { createHash } from 'node:crypto';
import {
  type AuthorizationRequestParams,
  IdentityProviderUnavailableError,
  type IIdentityProvider,
  InvalidIdentityError,
} from '../../src/modules/auth/application/ports/identity-provider.port.js';
import type { VerifiedIdentity } from '../../src/modules/auth/application/types/auth.types.js';

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ControlledIdentityProvider implements IIdentityProvider {
  buildAuthorizationUrl(params: AuthorizationRequestParams): string {
    const query = new URLSearchParams({
      state: params.state,
      hd: params.allowedDomain,
    });
    return `https://idp.pruebas.local/authorize?${query.toString()}`;
  }

  exchangeCodeAndVerifyIdentity(
    code: string,
    expectedNonce: string,
  ): Promise<VerifiedIdentity> {
    if (!expectedNonce || !code) {
      return Promise.reject(new InvalidIdentityError('test_missing_code'));
    }

    if (code === 'test:unavailable') {
      return Promise.reject(
        new IdentityProviderUnavailableError('test_provider_unavailable'),
      );
    }

    if (code === 'test:invalid' || code.startsWith('invalid')) {
      return Promise.reject(
        new InvalidIdentityError('test_invalid_identity_response'),
      );
    }

    let emailVerified = true;
    let overrideHostedDomain: string | null | undefined;
    let explicitSubject: string | undefined;
    let rawEmail: string | null = null;

    if (code.startsWith('test-sub:')) {
      const rest = code.slice('test-sub:'.length);
      const [emailPart, subPart] = rest.split('|');
      rawEmail = emailPart?.trim().toLowerCase() ?? null;
      explicitSubject = subPart?.trim();
    } else if (code.startsWith('test:')) {
      rawEmail = code.slice('test:'.length).trim().toLowerCase();
    } else if (code.startsWith('test-unverified:')) {
      emailVerified = false;
      rawEmail = code.slice('test-unverified:'.length).trim().toLowerCase();
    } else if (code.startsWith('test-no-hd:')) {
      overrideHostedDomain = null;
      rawEmail = code.slice('test-no-hd:'.length).trim().toLowerCase();
    } else if (code.startsWith('test-wrong-hd:')) {
      overrideHostedDomain = 'otro-dominio.edu.bo';
      rawEmail = code.slice('test-wrong-hd:'.length).trim().toLowerCase();
    }

    if (!rawEmail || !SIMPLE_EMAIL_REGEX.test(rawEmail)) {
      return Promise.reject(
        new InvalidIdentityError('test_malformed_identity_code'),
      );
    }

    const emailDomain = rawEmail.split('@')[1]?.toLowerCase();
    const hostedDomain =
      overrideHostedDomain === null
        ? undefined
        : (overrideHostedDomain ?? emailDomain);

    const subjectHash = createHash('sha256')
      .update(rawEmail)
      .digest('hex')
      .slice(0, 20);

    return Promise.resolve({
      subject: explicitSubject || `test-sub-${subjectHash}`,
      email: rawEmail,
      emailVerified,
      hostedDomain,
      fullName: rawEmail.split('@')[0],
    });
  }
}
