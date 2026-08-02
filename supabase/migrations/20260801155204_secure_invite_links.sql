do $$
begin
  create type public.invite_link_status as enum (
    'active',
    'revoked'
  );
exception
  when duplicate_object then null;
end
$$;

create table if not exists public.session_invite_links (
  id uuid primary key default gen_random_uuid(),

  session_id uuid not null
    references public.sessions(id)
    on delete cascade,

  created_by_user_id uuid not null
    references public.telegram_users(id)
    on delete restrict,

  /*
   * Makes link creation safe to retry.
   */
  client_request_id uuid not null,

  /*
   * The plaintext invitation token is never stored.
   * Only its lowercase SHA-256 hexadecimal hash is kept.
   */
  token_hash text not null unique,

  /*
   * A small non-secret prefix for administration and
   * support without displaying the full bearer token.
   */
  token_hint text not null,

  /*
   * Allows future invitation-key rotation.
   */
  token_version smallint not null default 1,

  status public.invite_link_status
    not null default 'active',

  max_uses integer not null default 1,
  use_count integer not null default 0,

  expires_at timestamptz not null,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  last_used_at timestamptz,
  revoked_at timestamptz,

  constraint invite_links_creator_request_unique
    unique (
      created_by_user_id,
      client_request_id
    ),

  constraint invite_links_token_hash_format
    check (
      token_hash ~ '^[0-9a-f]{64}$'
    ),

  constraint invite_links_token_hint_format
    check (
      token_hint ~ '^[A-Za-z0-9_-]{8}$'
    ),

  constraint invite_links_token_version_valid
    check (
      token_version between 1 and 32767
    ),

  constraint invite_links_max_uses_range
    check (
      max_uses between 1 and 100
    ),

  constraint invite_links_use_count_valid
    check (
      use_count between 0 and max_uses
    ),

  constraint invite_links_expiry_valid
    check (
      expires_at > created_at
    ),

  constraint invite_links_revocation_consistent
    check (
      (
        status = 'active'
        and revoked_at is null
      )
      or
      (
        status = 'revoked'
        and revoked_at is not null
      )
    )
);

alter table public.session_participants
  add column if not exists invite_link_id uuid
    references public.session_invite_links(id)
    on delete set null;

create index if not exists
  invite_links_session_created_idx
on public.session_invite_links (
  session_id,
  created_at desc
);

create index if not exists
  invite_links_creator_idx
on public.session_invite_links (
  created_by_user_id
);

create index if not exists
  invite_links_active_expiry_idx
on public.session_invite_links (
  expires_at
)
where status = 'active';

create index if not exists
  participants_invite_link_idx
on public.session_participants (
  invite_link_id
)
where invite_link_id is not null;

drop trigger if exists
  session_invite_links_set_updated_at
on public.session_invite_links;

create trigger session_invite_links_set_updated_at
before update on public.session_invite_links
for each row
execute function public.set_updated_at();

alter table public.session_invite_links
  enable row level security;

comment on table public.session_invite_links is
  'Hashed, expiring and revocable invitation links for temporary sessions.';

comment on column public.session_invite_links.token_hash is
  'SHA-256 hash of the opaque invitation bearer token; plaintext is never stored.';

comment on column public.session_invite_links.token_hint is
  'Non-secret prefix used to distinguish invitation links operationally.';

comment on column public.session_invite_links.client_request_id is
  'Idempotency identifier used to prevent duplicate link creation.';

comment on column public.session_participants.invite_link_id is
  'Invitation link through which the participant first entered the session.';
