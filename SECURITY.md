# Security policy

Switchyard is a demonstration. All money is fake, and the sandbox holds no
real customer data. It is not NPCI-compliant and not affiliated with NPCI.

## Reporting

Please report vulnerabilities privately through GitHub's "Report a
vulnerability" (security advisories) on this repository rather than in a
public issue. Include steps to reproduce. You can expect an acknowledgement
within a week.

In scope: the sandbox API, the web app, the protocol and simulator code, the
build and CI configuration. Out of scope: denial of service by volume against
the free-tier deployment, and findings that need a compromised host.

## Design

The threat model, mitigations, and residual risks are in
[docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).
