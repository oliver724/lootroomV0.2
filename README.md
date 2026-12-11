# Lootroom

A GitHub Pages gaming chat front end with Supabase accounts, shared live messages, and Jitsi voice rooms. There is no build step. GitHub Pages hosts only the website; a Supabase project and a deployed Edge Function are needed for shared accounts, chat, and push notifications.

## Set up accounts, chat, and calls

1. Create a Supabase project.
2. In **Authentication → Providers → Email**, disable email confirmations. Lootroom uses username/password only and maps each username to a reserved `.invalid` email alias; it does not collect email addresses, so password reset is unavailable.
3. Open **SQL Editor**, run the full [`supabase/schema.sql`](supabase/schema.sql), and confirm it completes. If you already ran an older version, run this updated file again to add spaces, friends, private-space access, events, and attachment storage. It backfills existing users into the built-in spaces.
4. In **Project Settings → API**, copy the **Project URL** and the **publishable** key (or legacy `anon` key) into `config.js` as `supabaseUrl` and `supabaseAnonKey`. Never put a `service_role` or secret key in this website.
5. Push the project to the `main` branch of a GitHub repository. In **Settings → Pages → Build and deployment**, select **GitHub Actions**. The included workflow deploys on each push.

Members can discover and join public spaces, or create private invite-only spaces and add accepted friends directly. Friend requests require acceptance. Each space has shared chat, reactions, voice lounges, and events with RSVPs. Image/file attachments are stored in the private Supabase Storage bucket created by the schema; images, PDFs, and text files are limited to 8 MB. Gifts are virtual chat messages, not purchases. Custom text channels remain local to each browser. Voice calls use public Jitsi rooms; anyone with a room link may be able to join, so don’t treat calls as private.

Use the people icon in the header to send friend requests by exact username. Create a private space with the **+** button on the left, then open **Explore** and choose **Invite** on your space to add accepted friends.

## Set up mobile push notifications

Push needs the site deployed over HTTPS (GitHub Pages provides HTTPS), Supabase Edge Functions, and VAPID keys. Notifications contain a sender and channel, not the message text. Call alerts expire after two minutes; tapping one opens a call prompt, and the recipient must tap **Join** to enter.

1. Generate a VAPID key pair with `npx --yes web-push generate-vapid-keys`. Keep the private key secret.
2. Put the **public** VAPID key in `config.js` as `vapidPublicKey`. The private key must never be added to the website or GitHub.
3. Install and authenticate the Supabase CLI, link it to your project, then deploy the function:

   ```powershell
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   npx supabase secrets set VAPID_PUBLIC_KEY=YOUR_PUBLIC_KEY VAPID_PRIVATE_KEY=YOUR_PRIVATE_KEY VAPID_SUBJECT=mailto:YOUR_EMAIL
   npx supabase functions deploy send-push
   ```

   Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions. Do not copy the service-role key into `config.js`.
4. Redeploy the site after editing `config.js`. Sign in on each device, click the bell button, and allow notifications. The subscription is associated with the active space; switching spaces updates it.
5. On iPhone/iPad, open the deployed site in Safari, use **Share → Add to Home Screen**, launch the installed app, and then enable notifications. Web Push on iOS/iPadOS requires Home Screen installation and iOS/iPadOS 16.4 or later. Android/browser support depends on the browser and device notification settings.

If the bell reports an error, check the browser’s notification permission, the public key in `config.js`, the function secrets, and the Supabase Edge Function logs. Notifications cannot arrive while a device is powered off or has no network; expired call alerts will not ring later.
