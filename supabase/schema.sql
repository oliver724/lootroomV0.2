create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique
    check (username ~ '^[A-Za-z0-9_]{3,20}$'),
  created_at timestamptz not null default now()
);

create table if not exists public.spaces (
  id text primary key default gen_random_uuid()::text,
  name text not null check (char_length(name) between 2 and 30),
  description text not null default '' check (char_length(description) <= 120),
  is_private boolean not null default false,
  owner_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.spaces add column if not exists is_private boolean not null default false;

insert into public.spaces (id, name, description)
values
  ('guild', 'The Guild', 'The lobby for all things gaming'),
  ('valorant', 'VALORANT', 'One more game? You know it.'),
  ('cozy', 'Cozy Corner', 'A little corner to unwind'),
  ('indies', 'Indie Arcade', 'Good games, made with heart.')
on conflict (id) do nothing;

create table if not exists public.space_members (
  space_id text not null references public.spaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  invited_by uuid references auth.users (id) on delete set null,
  joined_at timestamptz not null default now(),
  primary key (space_id, user_id)
);

alter table public.space_members add column if not exists invited_by uuid references auth.users (id) on delete set null;

create table if not exists public.friend_requests (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users (id) on delete cascade,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  check (sender_id <> recipient_id),
  unique (sender_id, recipient_id)
);

alter table public.friend_requests
  drop constraint if exists friend_requests_sender_id_recipient_id_key;
create unique index if not exists friend_requests_pending_pair_idx
  on public.friend_requests (sender_id, recipient_id)
  where status = 'pending';

create table if not exists public.friends (
  user_a uuid not null references auth.users (id) on delete cascade,
  user_b uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);

create or replace function public.add_friend_pair()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'accepted' and old.status = 'pending' then
    insert into public.friends (user_a, user_b)
    values (least(new.sender_id, new.recipient_id), greatest(new.sender_id, new.recipient_id))
    on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists on_lootroom_friend_request_accepted on public.friend_requests;
create trigger on_lootroom_friend_request_accepted
  after update of status on public.friend_requests
  for each row execute function public.add_friend_pair();

create or replace function public.add_space_owner_as_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.owner_id is not null then
    insert into public.space_members (space_id, user_id)
    values (new.id, new.owner_id)
    on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists on_lootroom_space_created on public.spaces;
create trigger on_lootroom_space_created
  after insert on public.spaces
  for each row execute function public.add_space_owner_as_member();

create or replace function public.handle_new_lootroom_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, username)
  values (new.id, new.raw_user_meta_data ->> 'username');
  insert into public.space_members (space_id, user_id)
  select id, new.id
  from public.spaces
  where id in ('guild', 'valorant', 'cozy', 'indies')
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists on_lootroom_user_created on auth.users;
create trigger on_lootroom_user_created
  after insert on auth.users
  for each row execute function public.handle_new_lootroom_user();

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  space_id text not null,
  channel_name text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  author_username text not null,
  content text not null check (char_length(content) between 1 and 500),
  attachment_path text,
  created_at timestamptz not null default now()
);

alter table public.messages add column if not exists attachment_path text;

create index if not exists messages_channel_created_at_idx
  on public.messages (space_id, channel_name, created_at desc);

create table if not exists public.message_reactions (
  message_id uuid not null references public.messages (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  emoji text not null check (emoji in ('👍', '❤️', '😂', '🎮')),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);

create table if not exists public.voice_rooms (
  space_id text not null,
  channel_name text not null,
  display_name text not null default 'Squad voice',
  room_name text not null unique,
  owner_id uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (space_id, channel_name)
);

alter table public.voice_rooms add column if not exists owner_id uuid references auth.users (id) on delete set null default auth.uid();
alter table public.voice_rooms add column if not exists display_name text not null default 'Squad voice';

create or replace function public.add_default_voice_to_space()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.voice_rooms (space_id, channel_name, display_name, room_name, owner_id)
  values (
    new.id,
    'squad-voice',
    'Squad voice',
    'lootroom-' || replace(gen_random_uuid()::text, '-', ''),
    new.owner_id
  )
  on conflict (space_id, channel_name) do nothing;
  return new;
end;
$$;

drop trigger if exists on_lootroom_space_voice_created on public.spaces;
create trigger on_lootroom_space_voice_created
  after insert on public.spaces
  for each row execute function public.add_default_voice_to_space();

insert into public.voice_rooms (space_id, channel_name, display_name, room_name)
select id, 'squad-voice', 'Squad voice', 'lootroom-' || replace(gen_random_uuid()::text, '-', '')
from public.spaces
on conflict (space_id, channel_name) do nothing;

create table if not exists public.space_events (
  id uuid primary key default gen_random_uuid(),
  space_id text not null references public.spaces (id) on delete cascade,
  creator_id uuid not null references auth.users (id) on delete cascade,
  creator_username text not null,
  title text not null check (char_length(title) between 3 and 80),
  game text not null check (char_length(game) between 1 and 60),
  starts_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists space_events_upcoming_idx
  on public.space_events (space_id, starts_at);

create table if not exists public.event_rsvps (
  event_id uuid not null references public.space_events (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  username text not null,
  created_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

create table if not exists public.push_subscriptions (
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null,
  space_id text not null,
  subscription jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, endpoint)
);

create table if not exists public.call_events (
  id uuid primary key default gen_random_uuid(),
  space_id text not null,
  channel_name text not null,
  room_name text not null,
  caller_id uuid not null references auth.users (id) on delete cascade,
  caller_username text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (expires_at > created_at and expires_at <= created_at + interval '5 minutes')
);

create table if not exists public.push_dispatches (
  event_key text primary key,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.spaces enable row level security;
alter table public.space_members enable row level security;
alter table public.friend_requests enable row level security;
alter table public.friends enable row level security;
alter table public.messages enable row level security;
alter table public.message_reactions enable row level security;
alter table public.voice_rooms enable row level security;
alter table public.space_events enable row level security;
alter table public.event_rsvps enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.call_events enable row level security;
alter table public.push_dispatches enable row level security;

revoke all on public.profiles, public.spaces, public.space_members, public.friend_requests,
  public.friends, public.messages,
  public.message_reactions, public.voice_rooms, public.space_events, public.event_rsvps,
  public.push_subscriptions, public.call_events, public.push_dispatches
  from anon, authenticated;
grant usage on schema public to authenticated;
grant usage on schema public to service_role;
grant select on public.profiles to authenticated;
grant select, insert on public.spaces to authenticated;
grant select, insert, delete on public.space_members to authenticated;
grant select, insert on public.friend_requests to authenticated;
grant update (status) on public.friend_requests to authenticated;
grant select on public.friends to authenticated;
grant select, insert on public.messages to authenticated;
grant select, insert, delete on public.message_reactions to authenticated;
grant select, insert, delete on public.voice_rooms to authenticated;
grant select, insert on public.space_events to authenticated;
grant select, insert, delete on public.event_rsvps to authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant select, insert on public.call_events to authenticated;
grant select, insert, delete on public.push_dispatches to service_role;
revoke execute on function public.handle_new_lootroom_user() from public, anon, authenticated;
revoke execute on function public.add_space_owner_as_member() from public, anon, authenticated;
revoke execute on function public.add_default_voice_to_space() from public, anon, authenticated;
revoke execute on function public.add_friend_pair() from public, anon, authenticated;

insert into public.space_members (space_id, user_id)
select spaces.id, profiles.id
from public.spaces
cross join public.profiles
where spaces.id in ('guild', 'valorant', 'cozy', 'indies')
on conflict do nothing;

drop policy if exists "Signed-in users can discover spaces" on public.spaces;
create policy "Signed-in users can discover spaces"
  on public.spaces for select to authenticated
  using (
    not is_private
    or owner_id = (select auth.uid())
    or exists (
      select 1 from public.space_members
      where space_members.space_id = spaces.id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can create spaces as owners" on public.spaces;
create policy "Users can create spaces as owners"
  on public.spaces for insert to authenticated
  with check ((select auth.uid()) = owner_id);

drop policy if exists "Users can read their space memberships" on public.space_members;
create policy "Users can read their space memberships"
  on public.space_members for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can join spaces as themselves" on public.space_members;
create policy "Users can join spaces as themselves"
  on public.space_members for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.spaces
      where spaces.id = space_members.space_id
        and not spaces.is_private
    )
  );

drop policy if exists "Space owners can invite friends" on public.space_members;
create policy "Space owners can invite friends"
  on public.space_members for insert to authenticated
  with check (
    exists (
      select 1 from public.spaces
      where spaces.id = space_members.space_id
        and spaces.is_private
        and spaces.owner_id = (select auth.uid())
    )
    and exists (
      select 1 from public.friends
      where friends.user_a = least((select auth.uid()), space_members.user_id)
        and friends.user_b = greatest((select auth.uid()), space_members.user_id)
    )
  );

drop policy if exists "Users can leave spaces" on public.space_members;
create policy "Users can leave spaces"
  on public.space_members for delete to authenticated
  using (
    (select auth.uid()) = user_id
    and not exists (
      select 1 from public.spaces
      where spaces.id = space_members.space_id
        and spaces.owner_id = (select auth.uid())
    )
  );

drop policy if exists "Users can read their friend requests" on public.friend_requests;
create policy "Users can read their friend requests"
  on public.friend_requests for select to authenticated
  using ((select auth.uid()) in (sender_id, recipient_id));

drop policy if exists "Users can send friend requests" on public.friend_requests;
create policy "Users can send friend requests"
  on public.friend_requests for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and status = 'pending'
    and exists (select 1 from public.profiles where profiles.id = recipient_id)
  );

drop policy if exists "Recipients can answer friend requests" on public.friend_requests;
create policy "Recipients can answer friend requests"
  on public.friend_requests for update to authenticated
  using (recipient_id = (select auth.uid()) and status = 'pending')
  with check (recipient_id = (select auth.uid()) and status in ('accepted', 'declined'));

drop policy if exists "Users can read their friends" on public.friends;
create policy "Users can read their friends"
  on public.friends for select to authenticated
  using ((select auth.uid()) in (user_a, user_b));

drop policy if exists "Signed-in users can read profiles" on public.profiles;
create policy "Signed-in users can read profiles"
  on public.profiles for select to authenticated
  using (true);

drop policy if exists "Signed-in users can read messages" on public.messages;
create policy "Signed-in users can read messages"
  on public.messages for select to authenticated
  using (
    exists (
      select 1 from public.space_members
      where space_members.space_id = messages.space_id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can send messages as themselves" on public.messages;
create policy "Users can send messages as themselves"
  on public.messages for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.space_members
      where space_members.space_id = messages.space_id
        and space_members.user_id = (select auth.uid())
    )
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.username = author_username
    )
  );

drop policy if exists "Signed-in users can read reactions" on public.message_reactions;
create policy "Signed-in users can read reactions"
  on public.message_reactions for select to authenticated
  using (
    exists (
      select 1 from public.messages
      where messages.id = message_reactions.message_id
    )
  );

drop policy if exists "Users can react as themselves" on public.message_reactions;
create policy "Users can react as themselves"
  on public.message_reactions for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.messages
      where messages.id = message_reactions.message_id
    )
  );

drop policy if exists "Users can remove their own reactions" on public.message_reactions;
create policy "Users can remove their own reactions"
  on public.message_reactions for delete to authenticated
  using (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.messages
      where messages.id = message_reactions.message_id
    )
  );

drop policy if exists "Signed-in users can find voice rooms" on public.voice_rooms;
create policy "Signed-in users can find voice rooms"
  on public.voice_rooms for select to authenticated
  using (
    exists (
      select 1 from public.space_members
      where space_members.space_id = voice_rooms.space_id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Signed-in users can create voice rooms" on public.voice_rooms;
create policy "Signed-in users can create voice rooms"
  on public.voice_rooms for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and exists (
      select 1 from public.space_members
      where space_members.space_id = voice_rooms.space_id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Owners can delete voice rooms" on public.voice_rooms;
create policy "Owners can delete voice rooms"
  on public.voice_rooms for delete to authenticated
  using (owner_id = (select auth.uid()));

drop policy if exists "Members can read space events" on public.space_events;
create policy "Members can read space events"
  on public.space_events for select to authenticated
  using (
    exists (
      select 1 from public.space_members
      where space_members.space_id = space_events.space_id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Members can create space events" on public.space_events;
create policy "Members can create space events"
  on public.space_events for insert to authenticated
  with check (
    creator_id = (select auth.uid())
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.username = creator_username
    )
    and exists (
      select 1 from public.space_members
      where space_members.space_id = space_events.space_id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Members can read event RSVPs" on public.event_rsvps;
create policy "Members can read event RSVPs"
  on public.event_rsvps for select to authenticated
  using (
    exists (
      select 1 from public.space_events
      join public.space_members on space_members.space_id = space_events.space_id
      where space_events.id = event_rsvps.event_id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can RSVP as themselves" on public.event_rsvps;
create policy "Users can RSVP as themselves"
  on public.event_rsvps for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.username = event_rsvps.username
    )
    and exists (
      select 1 from public.space_events
      join public.space_members on space_members.space_id = space_events.space_id
      where space_events.id = event_rsvps.event_id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can cancel their RSVPs" on public.event_rsvps;
create policy "Users can cancel their RSVPs"
  on public.event_rsvps for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users can manage their own push subscriptions" on public.push_subscriptions;
create policy "Users can manage their own push subscriptions"
  on public.push_subscriptions for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Signed-in users can read active call events" on public.call_events;
create policy "Signed-in users can read active call events"
  on public.call_events for select to authenticated
  using (
    expires_at > now()
    and exists (
      select 1 from public.space_members
      where space_members.space_id = call_events.space_id
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can create calls as themselves" on public.call_events;
create policy "Users can create calls as themselves"
  on public.call_events for insert to authenticated
  with check (
    (select auth.uid()) = caller_id
    and expires_at > now()
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.username = caller_username
    )
    and exists (
      select 1 from public.space_members
      where space_members.space_id = call_events.space_id
        and space_members.user_id = (select auth.uid())
    )
    and exists (
      select 1 from public.voice_rooms
      where voice_rooms.space_id = call_events.space_id
        and voice_rooms.channel_name = call_events.channel_name
        and voice_rooms.room_name = call_events.room_name
    )
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-attachments',
  'chat-attachments',
  false,
  8388608,
  array['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'text/plain']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Space members can view chat attachments" on storage.objects;
create policy "Space members can view chat attachments"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'chat-attachments'
    and exists (
      select 1 from public.space_members
      where space_members.space_id = (storage.foldername(name))[1]
        and space_members.user_id = (select auth.uid())
    )
  );

drop policy if exists "Space members can upload chat attachments" on storage.objects;
create policy "Space members can upload chat attachments"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'chat-attachments'
    and exists (
      select 1 from public.space_members
      where space_members.space_id = (storage.foldername(name))[1]
        and space_members.user_id = (select auth.uid())
    )
  );

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages'
  ) then
    execute 'alter publication supabase_realtime add table public.messages';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_reactions'
  ) then
    execute 'alter publication supabase_realtime add table public.message_reactions';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'call_events'
  ) then
    execute 'alter publication supabase_realtime add table public.call_events';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'space_events'
  ) then
    execute 'alter publication supabase_realtime add table public.space_events';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'event_rsvps'
  ) then
    execute 'alter publication supabase_realtime add table public.event_rsvps';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'space_members'
  ) then
    execute 'alter publication supabase_realtime add table public.space_members';
  end if;
end;
$$;
