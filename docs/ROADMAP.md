# Roadmap

Out of scope for the current build, deliberately not implemented:

- Real UPI message formats.
- ISO 20022 mapping.
- Webhooks. Outbound calls to user-supplied URLs are an SSRF surface this
  build does not need.
- Network transport between actors in separate processes. Actors run in one
  process on an in-process transport.
- Linearizability checking of client-visible histories.
- Counterexample shrinking (minimising a failing seed's schedule).
- User accounts beyond sandbox API keys.
