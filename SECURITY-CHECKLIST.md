# Security checklist

Run through every item before any launch or release. Tick a box only after checking it in this project. Mark items that do not apply as "N/A".

## Login and accounts

- [ ] Sign-up is protected against bots (email or phone confirmation)
- [ ] New users confirm their email
- [ ] CAPTCHA on sign-up, not only on login
- [ ] Minimum password length is set
- [ ] Leaked password checks are on
- [ ] Passwords are hashed properly
- [ ] Password resets are rate limited per email or IP
- [ ] Sessions expire after a set number of days
- [ ] Redirects go only to your own domain
- [ ] If Google sign-in is offered, Apple sign-in is offered too
- [ ] Users can delete their account, and deletion erases their data from the database, not only hides the profile

## Secrets and configuration

- [ ] Secret keys stay on the server (.env), never in app code or GitHub
- [ ] API keys are hidden and limited to your own domain or app ID
- [ ] Environment variables are checked
- [ ] Git history is checked for leaked secrets
- [ ] Repository secret scanning is on
- [ ] There is one list of every key and where it lives
- [ ] Debug mode is off
- [ ] No exposed files

## Access and data

- [ ] Authentication is done properly
- [ ] User access is checked on every request
- [ ] Admin routes are protected
- [ ] The database is secured
- [ ] Storage buckets are locked to signed-in users
- [ ] Upload size is capped

## Application and API

- [ ] API endpoints are secured
- [ ] Rate limiting is in place
- [ ] Forms are sanitized
- [ ] Protected against cross-site scripting (XSS)
- [ ] CORS is checked
- [ ] Security headers are set

## Dependencies, repository and operations

- [ ] Dependencies are up to date
- [ ] Unused packages are removed
- [ ] Outdated package alerts are on
- [ ] The main branch is protected
- [ ] Each teammate has their own login
- [ ] Access is removed when someone leaves
- [ ] Domain registrar lock is on
- [ ] Payment fraud checks are on
- [ ] Alerts fire on sign-up spikes
- [ ] A full security audit has been run

## Legal

- [ ] Accessibility: screen readers and keyboard work on every button and form
- [ ] The privacy policy names every service that receives user data

## Mobile apps: Apple App Store rejection checks

- [ ] No Stripe checkout for in-app digital purchases
- [ ] Apple sign-in wherever Google sign-in exists
- [ ] Account deletion is available
- [ ] The app is more than a wrapped website
- [ ] A working demo login gives access to all features
- [ ] The UI works on iPad
- [ ] Screenshots match the app
- [ ] Screenshots mark paid features
- [ ] No "coming soon" screens
- [ ] Support and privacy links work
- [ ] There is a report button wherever users can comment
- [ ] Restore purchase works
