alter table public.sessions
  add column if not exists client_request_id uuid;

create unique index if not exists
  sessions_host_client_request_unique
on public.sessions (
  host_user_id,
  client_request_id
)
where client_request_id is not null;

create function public.create_session_draft(
  p_host_user_id uuid,
  p_client_request_id uuid,
  p_session_type public.session_type,
  p_title text,
  p_context_capsule text,
  p_organization text default null,
  p_agenda text default null,
  p_scheduled_at timestamptz default null,
  p_duration_minutes integer default null,
  p_expires_after_hours integer default null,
  p_retention_policy public.retention_policy default 'expire'
)
returns table (
  session_id uuid,
  reference_code text,
  status public.session_status,
  session_type public.session_type,
  title text,
  created_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_session public.sessions%rowtype;
begin
  if p_client_request_id is null then
    raise exception
      using
        errcode = '22023',
        message = 'client request id is required';
  end if;

  /*
   * Return the original session when this request
   * has already completed successfully.
   */
  select *
  into v_session
  from public.sessions
  where host_user_id = p_host_user_id
    and client_request_id = p_client_request_id
  limit 1;

  if not found then
    begin
      insert into public.sessions (
        host_user_id,
        client_request_id,
        session_type,
        status,
        title,
        context_capsule,
        organization,
        agenda,
        scheduled_at,
        duration_minutes,
        expires_after_hours,
        retention_policy
      )
      values (
        p_host_user_id,
        p_client_request_id,
        p_session_type,
        'draft',
        btrim(p_title),
        btrim(p_context_capsule),
        nullif(btrim(p_organization), ''),
        nullif(btrim(p_agenda), ''),
        p_scheduled_at,
        p_duration_minutes,
        p_expires_after_hours,
        p_retention_policy
      )
      returning *
      into v_session;

    exception
      when unique_violation then
        /*
         * Handles two identical requests arriving
         * at almost exactly the same time.
         */
        select *
        into v_session
        from public.sessions
        where host_user_id = p_host_user_id
          and client_request_id = p_client_request_id
        limit 1;

        if not found then
          raise;
        end if;
    end;
  end if;

  insert into public.session_participants (
    session_id,
    user_id,
    role,
    rsvp_status,
    responded_at,
    joined_at
  )
  values (
    v_session.id,
    p_host_user_id,
    'host',
    'accepted',
    now(),
    now()
  )
  on conflict (
    session_id,
    user_id
  )
  do nothing;

  return query
  select
    v_session.id,
    v_session.reference_code,
    v_session.status,
    v_session.session_type,
    v_session.title,
    v_session.created_at;
end;
$function$;

revoke execute on function public.create_session_draft(
  uuid,
  uuid,
  public.session_type,
  text,
  text,
  text,
  text,
  timestamptz,
  integer,
  integer,
  public.retention_policy
) from public, anon, authenticated;

grant execute on function public.create_session_draft(
  uuid,
  uuid,
  public.session_type,
  text,
  text,
  text,
  text,
  timestamptz,
  integer,
  integer,
  public.retention_policy
) to service_role;
