export const GEMINI_REQUEST_TIMEOUT_MS = 180_000;
export const S3_READ_TIMEOUT_MS = 60_000;

export async function withProviderDeadline<T>(
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  if (parentSignal?.aborted) {
    throw (
      parentSignal.reason ??
      new DOMException('Operation aborted', 'AbortError')
    );
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException(
        'Dependency deadline exceeded',
        'TimeoutError',
      );
      controller.abort(error);
      reject(error);
    }, timeoutMs);

    if (parentSignal) {
      onParentAbort = () => {
        const error =
          parentSignal.reason instanceof Error
            ? parentSignal.reason
            : new DOMException('Operation aborted', 'AbortError');
        controller.abort(error);
        reject(error);
      };
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  });

  try {
    return await Promise.race([deadline, operation(controller.signal)]);
  } finally {
    clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}
