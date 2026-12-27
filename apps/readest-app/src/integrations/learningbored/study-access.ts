// A generic HTTP 404 can come from the proxy. Only the API's not_found
// establishes that a previously accessible study target disappeared.
export function isMissingStudyTarget(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    error.status === 404 &&
    'code' in error &&
    error.code === 'not_found'
  );
}

export function lostStudyAccess(error: unknown): boolean {
  return (
    isMissingStudyTarget(error) ||
    (typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      (error.status === 401 || error.status === 403))
  );
}
