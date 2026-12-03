# Contributing to JOURNEYWAYS

Thank you for your interest in contributing to the JOURNEYWAYS research engine. As a project rooted in Gender, Race, Sexuality and Social Justice (GRSJ) research, we maintain strict standards for code quality, ethical data handling, and inclusive design.

---

## Guiding Principles

Before submitting any pull request, ensure your contribution aligns with our core pillars:

1. Privacy by Design: We never collect data we do not need. All user data must be isolated and protected by strict session scoping.
2. Inclusive, Pluralistic Language: Use open, neutral terminology so the project is a welcoming canvas for participants of all faiths and perspectives. We use "Character Sheet" (the Player Booklet's name for it) and similar neutral framing.
3. Technological Sovereignty: We favor self-hosted, open-source dependencies over third-party "Black Box" services.
4. Rock Solid Stability: Every new feature must be backed by automated tests to ensure no regressions in the character state machine or security layers.

---

## Development Workflow

### 1. Versioning
We follow Semantic Versioning (SemVer). 
- Major: Breaking changes.
- Minor: New features (e.g., adding the Journey Log).
- Patch: UI tweaks or bug fixes (e.g., typography or CSS fixes).

### 2. How changes reach this repository
This public repository receives one snapshot per release. Open an issue to discuss a change, or a pull request to propose one; a pull request is not merged here directly. If it is accepted, the change is applied by hand and arrives with the next release, credited in its notes.

### 3. Testing Requirements
We use Vitest for unit and integration testing. No pull request will be merged without:
- Zero Regressions: Passing existing tests.
- New Coverage: Tests for any new logic, especially regarding the Inactivity Reaper or Autosave systems.
- Security Audit: Verification that no PII is exposed in logs.

---

## Coding Standards

### Typography and Aesthetic
- Use sans-serif font stacks for all UI elements to ensure high readability and a modern, professional feel.
- Adhere to the "Ink and Earth" color palette for all character-related UI components.

### JSDoc and Documentation
Every function must be documented using JSDoc standards:
- @param and @returns with explicit types.
- @throws for error handling documentation.
- Use the internal AppError class for operational errors.

### Security
- Use Argon2id for any password-related logic.
- Ensure all forms are protected by rate-limiting and Cloudflare Turnstile.
- Any change to the database schema goes into `SCHEMA.sql` (there is no migrations framework), with the SQL needed to apply it to an existing database described in the pull request.

---

## Ethical Conduct

Contributors are expected to respect the diversity of the JOURNEYWAYS community. We prioritize:
- Gender-diverse and non-binary representation.
- Indigenous sovereignty in digital spaces.
- Respect for the privacy and anonymity of research participants.

---

## Contact and Support
For questions about the technical stack, open an issue. For questions about the research, use the contact form at https://www.journeyways.ca.