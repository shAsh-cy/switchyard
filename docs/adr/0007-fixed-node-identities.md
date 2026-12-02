# 0007 Fixed node identities and account layout

Status: accepted

Decision: node 0 is the client, 1 the PSP, 2 the switch, and banks start at
3. An `AccountID` carries its bank in its top 8 bits, and account numbers
1 to 4 are the funding, holds, payable, and receivable system accounts.

Why: traces and the UI can label lanes and accounts without a side table,
the switch routes a payment from the payer and payee IDs alone, and the
invariant checkers can classify any account in O(1).

Rejected: a registry of nodes and accounts. It would be one more piece of
state to persist, hash, and keep consistent across backends.
