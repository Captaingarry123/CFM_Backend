/** Who is making this request. Built by the auth hook from the session, never from the request body. */
export interface RequestIdentity {
  clientId: string;
  userId: string;
  roleKey: string;
  departmentCode: string;
  scope: 'fleet' | 'portfolio' | 'own_vessel';
  isClientAdmin: boolean;
  /** Risk & Compliance roles: may read every department, change nothing outside workflows. */
  readsAllDepartments: boolean;
  fullName: string;
  sessionId: string;
  requestId: string;
  /** Set when the user acts on a vessel they are covering for a colleague on leave. */
  actingForUserId?: string | null;
}
