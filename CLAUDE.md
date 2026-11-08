@README.md

Follow "Working rules" in the README, especially commit authorship, small commits and the AI log. Keep its status line, open fixes and roadmap checkboxes current as work lands.

## Course reference code

https://github.com/flydragon960/EnterpriseApplicationDesign_CodeBase holds the class examples (the textbook's Encore service, in Python). When working on a topic, check the matching chapter to see what the course expects, then write it fresh for Chantier in TypeScript. Do not copy this code into the repo: a project that merely reproduces Encore gets no design credit.

| Topic | Where |
|---|---|
| OpenAPI, conformance check | `chapter2/` (`listing_2_3_conformance.py`) |
| Contract-first, backward-compatible change | `chapter3/` |
| Layers, service layer | `chapter5/` |
| Repositories, migrations | `chapter6/` |
| Race reproduction, pessimistic and optimistic control, double click | `chapter7/` (`race.py`, `service.py`, `double_click.py`) |
| Auth, attacks, JWT | `chapter8/` (`auth.py`, `attacks.py`, `JWTDemo*/`) |
| Foreign service, worker, retries | `chapter9/` (`worker.py`, `payment_provider.py`) |
| Observability, testing | `chapter10/` (`observability.py`, `consumer_contract.py`) |
| Container, config, health | `chapter11/` |
| Rate limiting, circuit breaker, caching | `chapter12/` |
