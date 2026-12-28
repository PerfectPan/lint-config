export const pick = (flag: boolean, id: string): { ok: boolean; id?: string } => ({
  ok: true,
  ...(flag ? { id } : {})
});
