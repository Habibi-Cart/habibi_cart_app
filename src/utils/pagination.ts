export const PROFILE_PAGE_SIZE = 50;

/** A display window only. The source collection, order, selection and save scope stay intact. */
export function pageWindow(total: number, requested: number, size = PROFILE_PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.max(0, Math.min(pages - 1, requested));
  return { page, pages, start: page * size, end: Math.min(total, (page + 1) * size), total };
}
