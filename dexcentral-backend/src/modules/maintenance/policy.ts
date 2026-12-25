/**
 * Three rules that change how the PMS worked before there was a server. Ganesh decides
 * on each (25 Dec 2026); until then they are off and the PMS works as its screens always did.
 */
export const policy = {
  /** A priority A or statutory job is verified by a second person in the Live Inbox (PMV). Off: the tick box of whoever closes it. */
  secondPersonVerifies: false,
  /** A job goes to dry dock only after the Technical Superintendent approved it (PMP). Off: "Defer to DMO" at close-out does it. */
  deferralNeedsApproval: false,
  /** Whoever did the job is the login. Off: a name and crew ID are typed too, and both are kept. */
  nameFromLogin: false,
};
