# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's private vulnerability reporting:
<https://github.com/MoeTahech/racklane/security/advisories/new>.

Do not open a public issue, pull request or discussion for a security problem.

Please include:

- what the problem is and what an attacker could do with it;
- the steps to reproduce it (URL or endpoint, request, account role needed);
- the affected commit or deployment, if you know it;
- any proof of concept, logs or screenshots, with personal data removed.

This is a solo project, so there is no service-level agreement. I aim to acknowledge a report
within 7 days, on a best-effort basis, and to keep you updated until it is fixed. With your
agreement, you are credited in the advisory once the fix is released.

## Supported versions

Only `main`, and whatever is deployed from it, is supported. There are no releases or maintained
older versions.

## Scope

In scope: this repository's code and any deployment built from `main`.

Out of scope: denial of service through traffic volume, social engineering, findings that
need a compromised device or browser, and reports produced only by automated scanners with no
demonstrated impact. Test against your own local instance; do not test against other people's
accounts or data.

There is no bug bounty.
