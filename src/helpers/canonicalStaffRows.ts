export function selectCanonicalStaffRows<
  T extends { id?: unknown }
>(
  rows: T[],
  normalize: (id: string) => string
) {
  const selected = new Map<string, {
    row: T;
    id: string;
    rawId: string;
    canonical: boolean;
  }>();

  for (const row of rows) {
    const rawId = String(row.id ?? "").trim();
    const id = normalize(rawId);

    if (!id) continue;

    const candidate = {
      row,
      id,
      rawId,
      canonical: rawId === id,
    };

    const current = selected.get(id);

    if (
      !current ||
      (candidate.canonical && !current.canonical) ||
      (
        !candidate.canonical &&
        !current.canonical &&
        (
          rawId.length < current.rawId.length ||
          (
            rawId.length === current.rawId.length &&
            rawId < current.rawId
          )
        )
      )
    ) {
      selected.set(id, candidate);
    }
  }

  return Array.from(selected.values());
}
