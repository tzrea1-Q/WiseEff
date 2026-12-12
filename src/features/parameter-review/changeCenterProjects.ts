// Each project fans out to several request types. Bound parallel work and stop
// scheduling the remaining projects when navigation or access changes.
export async function mapChangeProjects<T>(
  projectIds: readonly string[],
  load: (projectId: string) => Promise<T>,
  cancelled: () => boolean
): Promise<{ results: T[]; errors: unknown[] }> {
  const results: T[] = [];
  const errors: unknown[] = [];
  let next = 0;
  async function worker() {
    while (!cancelled() && next < projectIds.length) {
      const index = next++;
      try {
        results[index] = await load(projectIds[index]);
      } catch (error) {
        errors.push(error);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, projectIds.length) }, worker));
  // Preserve project order for requests with identical timestamps.
  return { results: results.filter(() => true), errors };
}
