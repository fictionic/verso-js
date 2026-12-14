# Verso

A modern rewrite of Redfin's [React Server](https://github.com/redfin/react-server) – performant server rendering via an isomorphic multi-root architecture, usable out of the box with Vite.

## Status

Pre-alpha. This is something I'm building for fun, and because I want to be able to experience the joy of React Server again. I don't have any illusions of this being used for anything serious, but I do want it to, you know, work.

## Coming from React Server?

Redfin alums should start by reading [this doc](docs/REACT_SERVER.md).

<!--
Short callout (2–3 sentences max) aimed at RS-familiar readers, who are the primary
initial audience. Acknowledge that the mental model is the same and point to the
dedicated "Coming from react-server" doc for the feature-comparison table. Things
worth mentioning that are genuinely different: TypeScript-first, Vite-based, and a
built-in isomorphic stores layer — the kind of thing RS left to userland (Redfin
had a proprietary Reflux-based framework; the bundled Redux adapter was largely
unused). Goal: let an RS alum skip straight to the comparison without having to
read the rest of the README first.
-->

## How it works

<!--
Two parts:

1. WHY — the SSR evolution story, for general audience.
   Early React SSR frameworks (react-server, Next.js with getInitialProps) converged
   on an isomorphic model: same code runs on server and client, data fetching works
   in both environments, client transitions happen without a server round-trip.
   Then the ecosystem pivoted: Next dropped isomorphic data fetching (getServerSideProps,
   2020), then moved toward server/client boundaries (Server Components, 2023). Verso
   is a bet that the original isomorphic direction was right, rebuilt with modern tooling.
   Keep this short — 2-3 paragraphs, no react-server implementation details.

2. WHAT — Verso's core model, directly.
   Topics to cover, roughly in this order:
     - Pages are split into multiple React roots rather than one tree.
     - Roots stream to the browser in document order, each hydrating as it arrives.
     - `TheFold` marks where the client bootstrap kicks in, before later roots have rendered.
     - Handlers run isomorphically — same code on server and client, no RSC-style split.
     - State lives outside React (the stores layer), so it can be populated on the server
       and rehydrated on the client without re-running render to produce it.
   No code in this section — the goal is to give the reader the mental model before
   they see any API.
-->

## A minimal page

<!--
The smallest useful `definePage` example: one `RootContainer`, `getTitle`, `getElements`,
no stores, no middleware. Follow with a short paragraph that names the moving parts
(`definePage`, `RootContainer`, the handler-object return shape) now that the reader
has seen them in context.
-->

## Adding state

<!--
Second example: the minimal page plus one store and a `StoreRoot`. This is where the
stores layer gets introduced — `defineZustandIsoStore` (or equivalent), `setAsync` for
async data, `StoreRoot` wiring a store instance into a subtree. Emphasize that the store
is created in the handler (`getRouteDirective`) and that SSR blocks on `whenReady` before
that root streams.
-->

## Getting started

<!--
The practical setup path:
  - `bun add @verso-js/verso` (+ a store adapter if using stores)
  - `vite.config.ts` with the verso plugin
  - `src/routes.ts` (`VersoRoutes`)
  - `bun run dev`
Keep this short — link to the demo package for a working reference.
-->

## Is Verso for you?

<!--
The existing "might like / should not use" lists, moved here so each bullet lands after
the reader understands the model. The "no out-of-order Suspense streaming" bullet, for
example, only makes sense once you know Verso streams roots in document order.
-->

You might like Verso if:

- You are familiar with React Server and want to use something essentially the same, but with full TypeScript support and a Vite dev server
- You want to write your code once and get server rendering for free
- You care a lot about Core Web Vitals, in particular LCP and CLS
- You don't like how the one-tree `renderToPipeableStream` paradigm encourages pop-in UI and want to explore alternatives

You should NOT use Verso if:

- You don't care about server rendering
- You don't want to use React (Verso only works with React)
- You want to do out-of-order streaming with Suspense (This is explictly not supported by Verso)
- You want clear boundaries between server components and client components in your application, such as with Server Components (All application code in Verso is run isomorphically)
- You want your whole application to be inside one React root (The whole point of Verso is to split pages into multiple roots)
- You want to keep your application state inside React (All server-side state needs to be external to React)
- You want to use atom-based state management (This would be very awkward in Verso)
- You want to have extremely optimized javascript bundles (This is a tradeoff with full isomorphism)

## Further reading

<!--
Links out:
  - ARCHITECTURE.md for internals
  - docs/REACT_SERVER.md for react-server veterans: the 2015 constraints that shaped
    react-server's design, how @redfin/stores came to be, concrete API differences
    between react-server and Verso, and the same story for @redfin/stores vs
    isomorphic-stores. Audience: people who've used react-server and want the
    specific comparison, not the general SSR history.
  - packages/demo for a working reference app
-->
