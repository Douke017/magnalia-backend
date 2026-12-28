import { describe, expect, it } from 'vitest';
import { InactiveTermError, ModelProviderError, processingFailure } from './processing-failure.js';

describe('Attribution of processing failures', () => {
  it('keeps unclassified internal errors separate from provider and term failures', () => {
    const error = new Error('private details');
    expect(processingFailure(error).codigo).toBe('ERROR_INTERNO');
    expect(processingFailure(new ModelProviderError(error)).codigo).toBe('PROVEEDOR_NO_DISPONIBLE');
    expect(processingFailure(new InactiveTermError()).codigo).toBe('SEMESTRE_NO_VIGENTE');
    for (const failure of [error, new ModelProviderError(error)]) {
      expect(processingFailure(failure).mensaje).not.toContain(error.message);
    }
  });
});
