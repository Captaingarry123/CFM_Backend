# Suppliers

One entry for each company the client buys from (`suppliers`, migration 009). Other modules keep a supplier's id, never a typed name.

- **Purchasing keeps the list, Risk & Compliance decides on the status.** Whoever chooses a supplier may not clear it. The status only changes when a screening (workflow `SCR`) is finished; no route sets it.
- **Managers who may ask for spending may add a supplier**, because a repair abroad cannot wait. The entry reads "Not screened yet" and its screening starts by itself.
- **Another name, country or registration number can be another company**, so the status goes back and a new screening starts. A blocked entry keeps its name.
- **Double entries** are refused when name and country are the same (409 `supplier_exists`) and asked about when the name is alike (409 `supplier_similar`, until `confirmedNew`). `names.ts` compares. Purchasing merges the rest: `merged_into` points to the entry that stays, and older records follow it.
- **A blocked supplier** (suspended or blacklisted) cannot be used in a request, and a request sent earlier cannot be approved. Only the Risk & Compliance Manager lifts it.
- **No bank details here.** Finance verifies those in workflow `BNK`.
