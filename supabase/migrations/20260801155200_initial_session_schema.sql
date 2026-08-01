create extension if not exists pgcrypto;

do $$
begin
  create type public.session_type as enum (
    'casual',
    'professional'
  );
exception
  when duplicate_object then null;
end
$$;

do $$
begin
  create type public.session_status as enum (
    'draft',
    'invited',
    'scheduled',
    'active',
    'ended',
    'expired',
    'archived'
  );
exception
  when duplicate_object then null;
end
$$;

do $$
begin
  create type public.participant_role as enum (
    'host',
    'participant'
  );
exception
  when duplicate_object then null;
end
$$;

do $$
begin
  create type public.rsvp_status as enum (
    'pending',
    'accepted',
    'maybe',
    'declined'
  );
exception
  when duplicate_object then null;
end
$$;

do $$
begin
  create type public.retention_policy as enum (
    'expire',
    'closed_record'
  );
exception
  when duplicate_object then null;
end
$$;

create table if not exists public.telegram_users (
  id uuid primary key default gen_random_uuid(),

  telegram_user_id bigint not null unique,
  username text,
  first_name text not null,
  last_name text,
  language_code text,
  photo_url text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint telegram_users_first_name_length
    check (
      char_length(first_name) between 1 and 100
    ),

  constraint telegram_users_username_length
    check (
      username is null
      or char_length(username) <= 64
    )
);

create table if not exists public.sessions (
  id uuid primary key default gen_random_uuid(),

  reference_code text not null unique default (
    'PS-' ||
    upper(
      substring(
        replace(gen_random_uuid()::text, '-', '')
        from 1 for 10
      )
    )
  ),

  host_user_id uuid not null
    references public.telegram_users(id)
    on delete restrict,

  session_type public.session_type not null,
  status public.session_status not null default 'draft',

  title text not null,
  context_capsule text not null,

  organization text,
  agenda text,

  scheduled_at timestamptz,
  duration_minutes integer,
  expires_after_hours integer,

  retention_policy public.retention_policy
    not null default 'expire',

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint sessions_title_length
    check (
      char_length(title) between 3 and 100
    ),

  constraint sessions_context_length
    check (
      char_length(context_capsule)
      between 10 and 500
    ),

  constraint sessions_organization_length
    check (
      organization is null
      or char_length(organization) <= 120
    ),

  constraint sessions_agenda_length
    check (
      agenda is null
      or char_length(agenda) <= 5000
    ),

  constraint sessions_duration_range
    check (
      duration_minutes is null
      or duration_minutes between 5 and 480
    ),

  constraint sessions_expiry_range
    check (
      expires_after_hours is null
      or expires_after_hours between 1 and 720
    )
);

create table if not exists public.session_participants (
  session_id uuid not null
    references public.sessions(id)
    on delete cascade,

  user_id uuid not null
    references public.telegram_users(id)
    on delete cascade,

  role public.participant_role
    not null default 'participant',

  rsvp_status public.rsvp_status
    not null default 'pending',

  invited_at timestamptz not null default now(),
  responded_at timestamptz,
  joined_at timestamptz,

  primary key (session_id, user_id)
);

create table if not exists public.session_invites (
  id uuid primary key default gen_random_uuid(),

  session_id uuid not null
    references public.sessions(id)
    on delete cascade,

  created_by_user_id uuid not null
    references public.telegram_users(id)
    on delete restrict,

  accepted_by_user_id uuid
    references public.telegram_users(id)
    on delete set null,

  invite_token uuid not null unique
    default gen_random_uuid(),

  status public.rsvp_status
    not null default 'pending',

  expires_at timestamptz not null
    default (now() + interval '7 days'),

  created_at timestamptz not null default now(),
  responded_at timestamptz,

  constraint session_invites_expiry_valid
    check (expires_at > created_at)
);

create index if not exists sessions_host_user_id_idx
  on public.sessions(host_user_id);

create index if not exists sessions_status_idx
  on public.sessions(status);

create index if not exists sessions_scheduled_at_idx
  on public.sessions(scheduled_at);

create index if not exists participants_user_id_idx
  on public.session_participants(user_id);

create index if not exists invites_session_id_idx
  on public.session_invites(session_id);

create index if not exists invites_token_idx
  on public.session_invites(invite_token);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists telegram_users_set_updated_at
  on public.telegram_users;

create trigger telegram_users_set_updated_at
before update on public.telegram_users
for each row
execute function public.set_updated_at();

drop trigger if exists sessions_set_updated_at
  on public.sessions;

create trigger sessions_set_updated_at
before update on public.sessions
for each row
execute function public.set_updated_at();

alter table public.telegram_users
  enable row level security;

alter table public.sessions
  enable row level security;

alter table public.session_participants
  enable row level security;

alter table public.session_invites
  enable row level security;

comment on table public.telegram_users is
  'Telegram identities verified by the backend.';

comment on table public.sessions is
  'Temporary casual conversations and professional meetings.';

comment on column public.sessions.context_capsule is
  'Only the deliberately approved context shared with invitees.';

comment on table public.session_participants is
  'Accepted or pending members of an isolated temporary session.';

comment on table public.session_invites is
  'Token-based invitations for temporary sessions.';
