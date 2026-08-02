alter table public.session_invite_links
  add column if not exists request_fingerprint text;

update public.session_invite_links
set request_fingerprint =
  md5(id::text) ||
  md5(id::text || ':legacy')
where request_fingerprint is null;

alter table public.session_invite_links
  alter column request_fingerprint set not null;

alter table public.session_invite_links
  add constraint invite_links_request_fingerprint_format
  check (
    request_fingerprint ~ '^[0-9a-f]{64}$'
  );

comment on column
  public.session_invite_links.request_fingerprint
is
  'Canonical SHA-256 request fingerprint used to reject idempotency-key reuse with changed parameters.';

create or replace function public.create_session_invite_link(
  p_session_id uuid,
  p_created_by_user_id uuid,
  p_client_request_id uuid,
  p_request_fingerprint text,
  p_token_hash text,
  p_token_hint text,
  p_token_version smallint,
  p_expires_at timestamptz,
  p_max_uses integer
)
returns table (
  invite_link_id uuid,
  returned_session_id uuid,
  reference_code text,
  session_title text,
  session_type public.session_type,
  invite_status public.invite_link_status,
  returned_token_hint text,
  returned_max_uses integer,
  use_count integer,
  expires_at timestamptz,
  created_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_session public.sessions%rowtype;
  v_invite public.session_invite_links%rowtype;
begin
  if p_client_request_id is null then
    raise exception
      using
        errcode = '22023',
        message = 'client request id is required';
  end if;

  if p_request_fingerprint
    !~ '^[0-9a-f]{64}$'
  then
    raise exception
      using
        errcode = '22023',
        message = 'request fingerprint is invalid';
  end if;

  if p_token_hash
    !~ '^[0-9a-f]{64}$'
  then
    raise exception
      using
        errcode = '22023',
        message = 'token hash is invalid';
  end if;

  if p_token_hint
    !~ '^[A-Za-z0-9_-]{8}$'
  then
    raise exception
      using
        errcode = '22023',
        message = 'token hint is invalid';
  end if;

  if p_token_version < 1 then
    raise exception
      using
        errcode = '22023',
        message = 'token version is invalid';
  end if;

  if p_max_uses < 1
    or p_max_uses > 100
  then
    raise exception
      using
        errcode = '22023',
        message = 'maximum uses must be between 1 and 100';
  end if;

  if p_expires_at <= now() + interval '5 minutes' then
    raise exception
      using
        errcode = '22023',
        message = 'invite must remain valid for at least 5 minutes';
  end if;

  if p_expires_at > now() + interval '30 days' then
    raise exception
      using
        errcode = '22023',
        message = 'invite expiry cannot exceed 30 days';
  end if;

  select s.*
  into v_session
  from public.sessions as s
  where s.id = p_session_id;

  if not found then
    raise exception
      using
        errcode = 'P0002',
        message = 'session not found';
  end if;

  if v_session.host_user_id
    <> p_created_by_user_id
  then
    raise exception
      using
        errcode = '42501',
        message = 'only the session host can create invitations';
  end if;

  if v_session.status in (
    'ended',
    'expired',
    'archived'
  ) then
    raise exception
      using
        errcode = '55000',
        message = 'this session can no longer accept invitations';
  end if;

  /*
   * First check whether this exact operation has
   * already been completed.
   */
  select l.*
  into v_invite
  from public.session_invite_links as l
  where l.created_by_user_id =
      p_created_by_user_id
    and l.client_request_id =
      p_client_request_id
  limit 1;

  if found then
    if (
      v_invite.session_id
        <> p_session_id
      or v_invite.request_fingerprint
        <> p_request_fingerprint
      or v_invite.token_hash
        <> p_token_hash
    ) then
      raise exception
        using
          errcode = '22023',
          message =
            'idempotency key was reused with different invitation parameters';
    end if;
  else
    begin
      insert into public.session_invite_links (
        session_id,
        created_by_user_id,
        client_request_id,
        request_fingerprint,
        token_hash,
        token_hint,
        token_version,
        status,
        max_uses,
        use_count,
        expires_at
      )
      values (
        p_session_id,
        p_created_by_user_id,
        p_client_request_id,
        p_request_fingerprint,
        p_token_hash,
        p_token_hint,
        p_token_version,
        'active',
        p_max_uses,
        0,
        p_expires_at
      )
      returning *
      into v_invite;

    exception
      when unique_violation then
        /*
         * Handles two identical requests arriving
         * concurrently.
         */
        select l.*
        into v_invite
        from public.session_invite_links as l
        where l.created_by_user_id =
            p_created_by_user_id
          and l.client_request_id =
            p_client_request_id
        limit 1;

        if not found then
          raise;
        end if;

        if (
          v_invite.session_id
            <> p_session_id
          or v_invite.request_fingerprint
            <> p_request_fingerprint
          or v_invite.token_hash
            <> p_token_hash
        ) then
          raise exception
            using
              errcode = '22023',
              message =
                'idempotency key was reused with different invitation parameters';
        end if;
    end;
  end if;

  /*
   * Creating the first invitation moves a draft
   * session into its invited lifecycle state.
   */
  update public.sessions as s
  set status = 'invited'
  where s.id = v_session.id
    and s.status = 'draft';

  return query
  select
    v_invite.id,
    v_session.id,
    v_session.reference_code,
    v_session.title,
    v_session.session_type,
    v_invite.status,
    v_invite.token_hint,
    v_invite.max_uses,
    v_invite.use_count,
    v_invite.expires_at,
    v_invite.created_at;
end;
$function$;

revoke execute on function
  public.create_session_invite_link(
    uuid,
    uuid,
    uuid,
    text,
    text,
    text,
    smallint,
    timestamptz,
    integer
  )
from public, anon, authenticated;

grant execute on function
  public.create_session_invite_link(
    uuid,
    uuid,
    uuid,
    text,
    text,
    text,
    smallint,
    timestamptz,
    integer
  )
to service_role;
