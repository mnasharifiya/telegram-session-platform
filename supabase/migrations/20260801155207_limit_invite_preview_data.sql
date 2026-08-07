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

    /*
     * This is the host-approved information intended
     * to help an invitee decide whether to participate.
     */
    s.context_capsule,

    s.organization,

    /*
     * Do not send the full agenda to an unopened
     * invitation. It becomes available only after an
     * affirmative RSVP or to the session host.
     */
    case
      when p.role = 'host'
        or p.rsvp_status in (
          'accepted',
          'maybe'
        )
      then s.agenda
      else null
    end,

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

comment on function
  public.resolve_session_invite(
    text,
    uuid
  )
is
  'Returns a privacy-limited invitation preview. Full agenda is returned only to the host or participants with accepted/maybe RSVP.';
