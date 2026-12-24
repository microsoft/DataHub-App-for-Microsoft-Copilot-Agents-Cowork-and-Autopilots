# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Inferred from the repository; not yet confirmed in an interview.

- **Primary:** AI adoption, change and IT leads who need to show how their organisation uses
  Microsoft 365 Copilot, agents, Cowork and Autopilots, and what it is worth.
- **Also:** finance and business leaders reading cost and value; admins who install and run it.

## Product Purpose

The DataHub App shows who uses AI, for what, what it costs, what it is worth, where to act and how
it is governed. Success: a reader answers each question without help and can act on it.

## Positioning

- Runs in the customer's own tenant, on their Fabric capacity or Azure resources. Data stays there.
- Free; customers pay only for the capacity it runs on.
- Joins Agent 365 Business Analytics exports and Entra org data, so every measure can be cut by any
  org attribute.

## Operating Context

- An admin runs the Windows installer (no admin rights) into a Fabric workspace or Azure.
- Two editions: **DataHub (API version)** and **DataHub (Viva)**. Each ships a React app and a Power
  BI Full report.
- The Viva edition reads A365 exports through a Fabric Dataflow Gen2 and the Viva Insights
  connector. A Viva Insights Analyst signs in once per customer.
- Data refreshes daily. App sign-in opens in the external browser.

## Capabilities and Constraints

- **Sections, in order:** Overview, Adoption, Use cases, Cost & consumption, Value, Opportunities,
  Governance. Resources: Explore data, Data health, Assumptions, Help.
- Every filter applies to every visual, including each page's Key insights (rule-based, not AI).
- **Privacy:** people are de-identified (PersonId) unless identifiable export is switched on. The app
  enforces the minimum group size; the export does not.
- **Person lists are opt-in** (Viva edition): withheld whole below the group size, capped at 1,000.
- Value and hours saved are modelled estimates, never observed facts. Say so.
- Optional modules: Azure consumption, Cowork / Work IQ / Copilot Studio cost APIs, Defender,
  Resource Graph, transcripts.
- **Open:** an AI interpret button needs an endpoint decision. Bulk MCP pulls await owner sign-off.

## Brand Commitments

- Call it the **DataHub App**. UK spelling. Concise, step-focused copy; fewer words.
- Never name customers, customer tenants or their internal apps in code, docs, commits or PR text.
  Use generic wording such as "a large tenant".

## Evidence on Hand

- Synthetic demo data and browser demos only (`app` demo mode,
  [Copilot-DataLab](https://ai-datalab.github.io/)). No testimonials, customer names or benchmarks:
  do not invent them.
- Page guide and screenshots: `docs/APP-GUIDE.md`, `media/pages/`.

## Product Principles

1. **One question per section**, answered in its header, then evidence.
2. **A natural story:** who → for what → cost → worth → act → govern. Each section links to the next.
3. **Clear over dense:** every chart states what it measures and its unit. Scroll rather than squeeze.
4. **Privacy by default:** group-size guards everywhere; person detail only when an install allows it.
5. **Honest numbers:** label estimates and gaps; never imply eligibility or proof the data lacks.

## Accessibility & Inclusion

- Usable on small screens: charts keep a readable size and the page scrolls.
- Never encode meaning by colour alone; label series and points directly.
