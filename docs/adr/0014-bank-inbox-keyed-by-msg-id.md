# 0014 The bank inbox is keyed by msg_id alone

Status: accepted

The protocol makes requests idempotent by `(sender, msg_id)`. Every request a
bank applies comes from the switch (payment steps) or the client
(`OpenAccount`), and a bank refuses a request kind from any other sender
before consulting the inbox. Within one bank the sender is therefore a
function of the message kind, and a `msg_id` already encodes the step. The
inbox key is the `msg_id` alone, which keeps it one 64-bit storage key.

If a future protocol lets two senders issue the same request kind to a bank,
the key must include the sender.
