/** The cookie that keeps a list's hidden columns. */
export const columnsCookie = (table: string) => `cols_${table.replace(/[^a-zA-Z0-9_-]/g, "")}`;
