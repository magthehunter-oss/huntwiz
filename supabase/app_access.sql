-- ============================================================
-- Hunt Wizard app — the two things the phone app needs that the Baseline
-- schema deliberately left open. Run once in the Hunt Wizard project's
-- Supabase SQL editor (Dashboard -> SQL Editor -> New query -> Run).
--
-- Neither can be done from the app or from the local pipeline scripts:
-- statement 1 is DDL on the `storage` schema (owner privileges), and
-- statement 2 reads `auth.users`, which PostgREST does not expose.
-- ============================================================


-- ---------- 1. Let members read their own property's photos ----------
-- The `deer-photos` bucket is private, by design — this is personal hunting
-- data. Private means the app cannot fetch an image without a signed URL, and
-- Storage will not sign a URL for a caller with no SELECT policy on the object.
-- Without this policy every photo tile in the app renders as "not uploaded"
-- even after the pipeline has uploaded it, with no error anywhere.
--
-- The path convention pipeline.py writes is
--   {property_slug}/{capture_date}/{sha256}{ext}
-- so the first folder segment IS the property slug, and the same
-- property_members join every table policy already uses applies here unchanged.
-- A user therefore sees exactly the photos of the properties they belong to —
-- not the whole bucket.
--
-- SELECT only. Uploading from the app is a separate, deliberate decision (see
-- schema.sql's note on client-side writes) and is not granted here.

drop policy if exists deer_photos_select_member on storage.objects;
create policy deer_photos_select_member on storage.objects
    for select to authenticated
    using (
        bucket_id = 'deer-photos'
        and exists (
            select 1 from public.property_members pm
            where pm.user_id = auth.uid()
              and pm.property_slug = (storage.foldername(name))[1]
        )
    );


-- ---------- 2. Grant your own account access to both properties ----------
-- Every table in this schema is behind RLS keyed on public.property_members,
-- and that table was left unseeded (schema.sql:469) because no auth users
-- existed yet. A brand-new signup can sign in successfully and still see an
-- empty app — that is the policy working, not a bug.
--
-- ORDER MATTERS: sign up inside the app FIRST (the account has to exist in
-- auth.users before this can match it), then run this. It is idempotent, so
-- re-running after a second signup is safe.
--
-- Change the email if you sign up as someone else. If this reports 0 rows,
-- the address does not match an existing account — check for a typo, or that
-- the confirmation link was clicked.

insert into public.property_members (property_slug, user_id, role)
select p.slug, u.id, 'owner'
from public.properties p
cross join auth.users u
where u.email = 'you@example.com'
on conflict (property_slug, user_id) do nothing;


-- ---------- 3. Let members UPLOAD a photo from the app ----------
-- Added when the Moultrie-photo upload feature shipped. Two policies, because a
-- successful upload is two writes: the bytes into Storage, then the row into
-- detections. Either one missing gives a failure that looks like the other's
-- fault -- an orphaned object with no row, or a row pointing at bytes that were
-- never accepted.
--
-- The previous version of this file said uploading from the app was "a separate,
-- deliberate decision and is not granted here". This is that decision, made.
--
-- SCOPED THE SAME WAY EVERYTHING ELSE IS: the first folder segment of the
-- storage key is the property slug, and the caller must hold a property_members
-- row for it. A user can write into their own properties' folders and nowhere
-- else, which is the identical rule the SELECT policy above already enforces.

drop policy if exists deer_photos_insert_member on storage.objects;
create policy deer_photos_insert_member on storage.objects
    for insert to authenticated
    with check (
        bucket_id = 'deer-photos'
        and exists (
            select 1 from public.property_members pm
            where pm.user_id = auth.uid()
              and pm.property_slug = (storage.foldername(name))[1]
        )
    );

-- No UPDATE or DELETE policy on storage.objects, deliberately. An upload is
-- append-only from the app's side; removing a photo is an operator action taken
-- by the pipeline as service_role (which bypasses RLS), not something a phone
-- can do. That also means a mis-uploaded photo needs a human to remove it, which
-- is the right amount of friction for destructive work.

-- detections: INSERT only, and only rows that are honestly labelled as uploads.
-- `authenticated` already holds the blanket INSERT/UPDATE/DELETE grants Supabase
-- hands out by default; RLS is what has been withholding them, so the WITH CHECK
-- below is the actual security boundary and every clause in it is load-bearing:
--
--   property_slug        -- membership, same rule as every other policy
--   photo_source         -- must be 'upload'. Without this a client could insert
--                           a row claiming to be a Cuddeback manifest row, which
--                           pipeline.py would then try to read off local disk.
--   storage_path         -- must sit under the same property's folder, so the
--                           row cannot point at another property's bytes
--   stage1/stage2 nulls  -- a client must not be able to arrive pre-classified.
--                           Classification is the pipeline's word, and a forged
--                           stage1_category would flow straight into
--                           camera_hours_counts and the forecast model.
--
-- There is still no UPDATE or DELETE policy: an uploaded row is immutable from
-- the phone.

drop policy if exists detections_insert_upload on public.detections;
create policy detections_insert_upload on public.detections
    for insert to authenticated
    with check (
        photo_source = 'upload'
        and stage1_processed_at is null
        and stage2_processed_at is null
        and stage1_category is null
        and storage_path is not null
        and split_part(storage_path, '/', 1) = property_slug
        and exists (
            select 1 from public.property_members pm
            where pm.user_id = auth.uid()
              and pm.property_slug = detections.property_slug
        )
    );


-- ---------- verification ----------
-- Expect one row per property for the address above.
select pm.property_slug, u.email, pm.role
from public.property_members pm
join auth.users u on u.id = pm.user_id
order by pm.property_slug;

-- Expect: deer_photos_select_member, deer_photos_insert_member,
--         detections_select_member, detections_insert_upload.
select schemaname, tablename, policyname, cmd
from pg_policies
where (schemaname = 'storage' and tablename = 'objects')
   or (schemaname = 'public'  and tablename = 'detections')
order by schemaname, policyname;
