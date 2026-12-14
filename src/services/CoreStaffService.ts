import { coreApiRequest } from "./coreApiClient";
import { mapCoreStaff } from "./coreBookingMappers";
import { selectCanonicalStaffRows } from "../helpers/canonicalStaffRows";
import { normalizeEmployeeIdentityId } from "../helpers/employeeIdentityId";
import type { CoreStaff } from "../types/coreApi";

export const CoreStaffService = {
  async list(
    query: { activeOnly?: boolean; serviceId?: string } = {}
  ): Promise<CoreStaff[]> {
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/staff",
      {
        query: {
          active: query.activeOnly === false ? undefined : true,
          serviceId: query.serviceId,
        },
      }
    );
    const selected = selectCanonicalStaffRows(
      rows,
      normalizeEmployeeIdentityId
    );

    return selected
      .filter(entry =>
        query.activeOnly === false || entry.canonical
      )
      .map(entry => {
        const staff = {
          ...mapCoreStaff(entry.row),
          id: entry.id,
        };

        if (entry.canonical) return staff;

        // Preserve legacy directory visibility for review,
        // but never use an alias as operational authority.
        return {
          ...staff,
          active: false,
          showOnBooking: false,
          specialties: [],
          schedules: [],
        };
      });
  },

  async get(id: string): Promise<CoreStaff> {
    const employeeId = normalizeEmployeeIdentityId(id);
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/staff/${encodeURIComponent(employeeId)}`
    );
    return { ...mapCoreStaff(row), id: employeeId || normalizeEmployeeIdentityId(row.id) };
  },

  async update(
    id: string,
    input: Record<string, unknown>
  ): Promise<CoreStaff> {
    const employeeId = normalizeEmployeeIdentityId(id);
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/staff/${encodeURIComponent(employeeId)}`,
      { method: "PATCH", body: input }
    );
    return { ...mapCoreStaff(row), id: employeeId || normalizeEmployeeIdentityId(row.id) };
  },
};
