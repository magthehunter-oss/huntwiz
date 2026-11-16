# HuntWiz 🦌

AI-powered deer movement and hunt-planning platform for iOS. HuntWiz ingests trail-camera detections, weather and wind data, and turns them into per-property activity views, outlooks and trip plans.

## Features
- **Properties & cameras** — per-property camera/stand view with recent activity counts
- **Photo archive** — classified detections filterable by camera and species
- **Map** — camera and stand locations with activity overlays
- **Outlook / forecast** — ranked time windows built from activity history, weather and wind freshness
- **Planner** — trip planning with session availability and post-trip recap
- **Ask your property** — AI chat grounded in the user's own data
- **Access control** — membership-based, enforced in the database

## Architecture highlights
- Row-level security on every table, keyed on property membership
- AI chat runs in a Supabase Edge Function that **never holds a service-role client** — every query runs under the caller's JWT, so RLS applies to AI retrieval too
- Per-user daily and global monthly spend caps on inference
- Ingestion pipeline runs as a scheduled batch job, separate from the app backend

## Tech stack
| Layer | Choice |
|---|---|
| App | React Native, Expo (expo-router), TypeScript, react-native-maps |
| Backend | Supabase (Postgres + RLS, Storage, Edge Functions on Deno) |
| AI | LLM chat and trip-recap via Edge Functions |
| Build/Release | EAS Build |

## Project layout
```
app/          tabs: home, map, photos, forecast, AI chat, planner
lib/          forecast/outlook scoring, planner, chat client, weather, data layer
supabase/     schema, RLS policies, Edge Functions (chat, trip-recap)
scripts/      dev utilities and checks
```

## Running locally
```bash
npm install
# add your Supabase URL + publishable key under app.json -> expo.extra
npx expo start
```
Never use a `service_role` key in the client. This is a portfolio copy: you need your own Supabase project, and `supabase/app_access.sql` uses a placeholder email.

## Status
Active development. Forecast outputs are only shown where the underlying model supports them.
