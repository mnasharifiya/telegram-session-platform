create table if not exists
public.session_invite_response_events (
  id uuid primary key default gen_random_uuid(),

  invite_link_id uuid not null
    references public.session_invite_links(id)
    on delete cascade,

  session_id uuid not null
    references public.sessions(id)
    on delete cascade,

  user_id uuid not null
    references public.telegram_users(id)
    on delete cascade,

  /*
   * Idempotency is scoped to one invitation and user.
   */
  client_request_id uuid not null,

  request_fingerprint text not null,

  previous_status public.rsvp_status,

  response_status public.rsvp_status not null,

  resulting_use_count integer not null,

  created_at timestamptz not null default now(),

  constraint invite_response_request_unique
    unique (
      invite_link_id,
      user_id,
      client_request_id
    ),

  constraint invite_response_fingerprint_format
    check (
      request_fingerprint ~ '^[0-9a-f]{64}$'
    ),

  constraint invite_response_status_valid
    check (
      response_status in (
        'accepted',
        'maybe',
        'declined'
      )
    ),

  constraint invite_response_previous_status_valid
    check (
      previous_status is null
      or previous_status in (
        'pending',
        'accepted',
        'maybe',
        'declined'
      )
    ),

  constraint invite_response_use_count_valid
    check (
      resulting_use_count >= 0
    )
);

create index if not exists
  invite_response_events_session_idx
on public.session_invite_response_events (
  session_id,
  created_at desc
);

create index if not exists
  invite_response_events_user_idx
on public.session_invite_response_events (
  user_id,
  created_at desc
);

alter table public.session_invite_response_events
  enable row level security;

comment on table
  public.session_invite_response_events
is
  'Immutable audit events for idempotent participant RSVP operations.';

comment on column
  public.session_invite_response_events.request_fingerprint
is
  'SHA-256 fingerprint used to detect idempotency-key reuse with changed parameters.';


create or replace function public.resolve_session_invite(
  p_token_hash text,
  p_user_id uuid
)
returns table (
  invite_link_id uuid,
  returned_session_id uuid,
  session_reference text,
  session_title text,
  returned_session_type public.session_type,
  approved_context text,
  organization text,
  agenda text,
  scheduled_at timestamptz,
  duration_minutes integer,
  invite_expires_at timestamptz,
  invite_max_uses integer,
  invite_use_count integer,
  has_capacity boolean,
  host_first_name text,
  host_last_name text,
  viewer_role public.participant_role,
  current_rsvp_status public.rsvp_status
)
language sql
stable
security invoker
set search_path = ''
as $function$
  select
    l.id,
    s.id,
    s.reference_code,
    s.title,
    s.session_type,
    s.context_capsule,
    s.organization,
    s.agenda,
    s.scheduled_at,
    s.duration_minutes,
    l.expires_at,
    l.max_uses,
    l.use_count,
    l.use_count < l.max_uses,
    h.first_name,
    h.last_name,
    p.role,
    coalesce(
      p.rsvp_status,
      'pending'::public.rsvp_status
    )
  from public.session_invite_links as l
  join public.sessions as s
    on s.id = l.session_id
  join public.telegram_users as h
    on h.id = s.host_user_id
  left join public.session_participants as p
    on p.session_id = s.id
    and p.user_id = p_user_id
  where l.token_hash = p_token_hash
    and l.status = 'active'
    and l.expires_at > now()
    and s.status not in (
      'ended',
      'expired',
      'archived'
    )
  limit 1;
$function$;

revoke execute on function
  public.resolve_session_invite(
    text,
    uuid
  )
from public, anon, authenticated;

grant execute on function
  public.resolve_session_invite(
    text,
    uuid
  )
to service_role;


create or replace function public.respond_session_invite(
  p_token_hash text,
  p_user_id uuid,
  p_client_request_id uuid,
  p_request_fingerprint text,
  p_response_status public.rsvp_status
)
returns table (
  returned_session_id uuid,
  session_reference text,
  session_title text,
  returned_response_status public.rsvp_status,
  invite_use_count integer,
  invite_max_uses integer,
  invite_expires_at timestamptz,
  response_recorded_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_invite public.session_invite_links%rowtype;
  v_session public.sessions%rowtype;
  v_participant public.session_participants%rowtype;
  v_event public.session_invite_response_events%rowtype;

  v_previous_status public.rsvp_status;
  v_resulting_use_count integer;
  v_responded_at timestamptz;
begin
  if p_token_hash
    !~ '^[0-9a-f]{64}$'
  then
    raise exception
      using
        errcode = '22023',
        message = 'invitation token is invalid';
  end if;

  if p_user_id is null
    or p_client_request_id is null
  then
    raise exception
      using
        errcode = '22023',
        message = 'response identity is incomplete';
  end if;

  if p_request_fingerprint
    !~ '^[0-9a-f]{64}$'
  then
    raise exception
      using
        errcode = '22023',
        message = 'request fingerprint is invalid';
  end if;

  if p_response_status not in (
    'accepted',
    'maybe',
    'declined'
  ) then
    raise exception
      using
        errcode = '22023',
        message =
          'response must be accepted, maybe, or declined';
  end if;

  /*
   * Serialize all responses using this invitation.
   * This protects the participant limit from races.
   */
  select l.*
  into v_invite
  from public.session_invite_links as l
  where l.token_hash = p_token_hash
  for update;

  if not found then
    raise exception
      using
        errcode = 'P0002',
        message = 'invitation is unavailable';
  end if;

  select s.*
  into v_session
  from public.sessions as s
  where s.id = v_invite.session_id;

  if not found then
    raise exception
      using
        errcode = 'P0002',
        message = 'invitation is unavailable';
  end if;

  if v_invite.status <> 'active'
    or v_invite.expires_at <= now()
    or v_session.status in (
      'ended',
      'expired',
      'archived'
    )
  then
    raise exception
      using
        errcode = '55000',
        message = 'invitation is no longer available';
  end if;

  /*
   * Return the original result for a safe retry.
   */
  select e.*
  into v_event
  from public.session_invite_response_events as e
  where e.invite_link_id = v_invite.id
    and e.user_id = p_user_id
    and e.client_request_id =
      p_client_request_id
  limit 1;

  if found then
    if v_event.request_fingerprint
        <> p_request_fingerprint
      or v_event.response_status
        <> p_response_status
    then
      raise exception
        using
          errcode = '22023',
          message =
            'idempotency key was reused with different response parameters';
    end if;

    return query
    select
      v_session.id,
      v_session.reference_code,
      v_session.title,
      v_event.response_status,
      v_event.resulting_use_count,
      v_invite.max_uses,
      v_invite.expires_at,
      v_event.created_at;

    return;
  end if;

  if v_session.host_user_id = p_user_id then
    raise exception
      using
        errcode = '55000',
        message =
          'the session host cannot respond to their own invitation';
  end if;

  select p.*
  into v_participant
  from public.session_participants as p
  where p.session_id = v_session.id
    and p.user_id = p_user_id
  for update;

  if found then
    if v_participant.role = 'host' then
      raise exception
        using
          errcode = '55000',
          message =
            'the session host cannot respond to this invitation';
    end if;

    if v_participant.invite_link_id is not null
      and v_participant.invite_link_id
        <> v_invite.id
    then
      raise exception
        using
          errcode = '55000',
          message =
            'this participant is already associated with another invitation';
    end if;

    v_previous_status =
      v_participant.rsvp_status;
  else
    v_previous_status = 'pending';
  end if;

  /*
   * Only accepted responses consume participant
   * capacity. Maybe and declined do not reserve seats.
   */
  if p_response_status = 'accepted'
    and v_previous_status <> 'accepted'
  then
    if v_invite.use_count
      >= v_invite.max_uses
    then
      raise exception
        using
          errcode = '55000',
          message =
            'invitation participant limit has been reached';
    end if;

    update public.session_invite_links as l
    set
      use_count = l.use_count + 1,
      last_used_at = now()
    where l.id = v_invite.id
    returning l.use_count
    into v_resulting_use_count;

  elsif p_response_status <> 'accepted'
    and v_previous_status = 'accepted'
    and v_participant.invite_link_id =
      v_invite.id
  then
    update public.session_invite_links as l
    set
      use_count = greatest(
        l.use_count - 1,
        0
      ),
      last_used_at = now()
    where l.id = v_invite.id
    returning l.use_count
    into v_resulting_use_count;

  else
    update public.session_invite_links as l
    set last_used_at = now()
    where l.id = v_invite.id
    returning l.use_count
    into v_resulting_use_count;
  end if;

  v_responded_at = now();

  insert into public.session_participants (
    session_id,
    user_id,
    role,
    rsvp_status,
    responded_at,
    invite_link_id
  )
  values (
    v_session.id,
    p_user_id,
    'participant',
    p_response_status,
    v_responded_at,
    v_invite.id
  )
  on conflict (
    session_id,
    user_id
  )
  do update
  set
    rsvp_status =
      excluded.rsvp_status,
    responded_at =
      excluded.responded_at,
    invite_link_id =
      coalesce(
        session_participants.invite_link_id,
        excluded.invite_link_id
      )
  returning *
  into v_participant;

  insert into
    public.session_invite_response_events (
      invite_link_id,
      session_id,
      user_id,
      client_request_id,
      request_fingerprint,
      previous_status,
      response_status,
      resulting_use_count
    )
  values (
    v_invite.id,
    v_session.id,
    p_user_id,
    p_client_request_id,
    p_request_fingerprint,
    v_previous_status,
    p_response_status,
    v_resulting_use_count
  )
  returning *
  into v_event;

  return query
  select
    v_session.id,
    v_session.reference_code,
    v_session.title,
    v_participant.rsvp_status,
    v_resulting_use_count,
    v_invite.max_uses,
    v_invite.expires_at,
    v_responded_at;
end;
$function$;

revoke execute on function
  public.respond_session_invite(
    text,
    uuid,
    uuid,
    text,
    public.rsvp_status
  )
from public, anon, authenticated;

grant execute on function
  public.respond_session_invite(
    text,
    uuid,
    uuid,
    text,
    public.rsvp_status
  )
to service_role;
