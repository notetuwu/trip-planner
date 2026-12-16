# Privacy

Trip Planner is an open-source app that runs on your own computer. It has no accounts of its own, no server run by its
developer, no analytics, no ads and no tracking. The developer receives nothing from your use of it.

## What stays on your computer

Your trips, their earlier versions, place lists, settings, API keys and caches are files in the app's data folder.

## Google Drive sync (optional)

Sync is off unless you set it up with your own Google client ID and secret and sign in with Google.

- **Access:** the app asks for Google Drive access, which technically covers your whole Drive, because that is what it
  takes to see files other people put in a folder shared with you. The app only uses the folders you add in Settings →
  Sync: it reads their names and trip files, writes the trips you choose to sync, and can make a new folder when you ask
  it to. Sync never deletes anything in your Drive. In the photo gallery you can delete a photo: after you confirm, your
  own file goes to the Drive trash, and someone else's is only removed from the folder.
- **Your account:** your name and email address are read to show who is signed in and to record who shared a trip.
- **Profile pictures:** the addresses of your picture and of the people on a shared folder or photo folder are kept on
  your computer to show who changed or uploaded what. The pictures load from Google; none are put in a trip file.
- **Shared trips:** a synced trip file holds the trip, its selected place lists, and the name and email address of the
  person who shared it. Everyone who can open that Drive folder can read it. Photo folders on your computer, file paths
  of place lists, and the prompts sent to AI models are left out.
- **Storage:** the sign-in token, client ID and secret stay in the app's data folder on your computer. They are sent
  only to Google.
- **Removing it:** sign out in Settings → Sync to delete the token and revoke the access, or remove the app at
  <https://myaccount.google.com/connections>. Files already in Drive stay there until you delete them.

Data from your Google account is not sold, used for advertising, or sent to the developer.

## Gmail booking emails (optional)

Gmail is off unless you connect it (Settings → Accounts → Google).

- **Access:** read-only. The app can't send, change, delete or mark mail as read. Each account you add is its own
  sign-in, apart from the one for Drive.
- **What's read:** only while "Add from Gmail" is open in the trip chat: the subject, sender, date and first words of the
  emails listed (your inbox, the booking emails or your search), and the whole of each email you open there, with its
  attachments.
- **Where it goes:** the email you pick is sent, when you send your chat message, to the AI model you chose for the chat
  (a cloud model's provider receives it; a local model keeps it on your computer). If you then keep the file, it's saved
  in the trip's `docs` folder, which everyone with access to a shared folder can open. The app keeps no other copy of
  your mail.
- **Storage:** the sign-in tokens stay in the app's data folder.
- **Removing it:** remove the account in Settings → Accounts, or remove the app at
  <https://myaccount.google.com/connections>.

## Dropbox sync and photos (optional)

Dropbox is off unless you set it up with your own Dropbox app key and sign in to Dropbox.

- **Access:** the app asks for "Full Dropbox" access, because that is what it takes to see folders other people shared
  with you. It only uses the folders you add for sync or photos: in sync folders it reads their names and trip files,
  writes the trips you choose to sync and makes a new folder when you ask it to. It adds a folder shared with you to your
  Dropbox when you choose it. It never deletes anything in your Dropbox.
- **Photos:** in a photo folder it reads the file list, thumbnails, the photos and videos you view, and the start of each
  JPEG and video to learn where and when it was taken. These stay on your computer (a list and what was read are kept in
  the app's data folder); photos are only read, never changed.
- **Your account:** your name and email address are read to show who is signed in and to record who shared a trip.
  Profile pictures of you and a shared folder's members are shown as described for Google Drive above.
- **Shared trips** and **storage** work as for Google Drive above: the token and app key stay in the app's data folder and
  are sent only to Dropbox.
- **Removing it:** sign out in Settings → Accounts, or remove the app at <https://www.dropbox.com/account/connected_apps>.

### Archmarshal Drive folders

A photo folder can be a folder in someone's Archmarshal Drive, added with the link Archmarshal gives for it (Copy link
for apps). The link holds a key to that one folder: whoever has it can see the folder through it (and add to it, when the
link allows that). Since the trip keeps it, everyone you share the trip with gets it too. The person who made the link
can revoke it in Archmarshal, and it stops working at once when the folder is no longer shared with them.

- **What's read:** the folder's file list, thumbnails, the photos and videos you view, and the start of each JPEG and
  video to learn where and when it was taken, only from the computer the link names (a Tailscale address). The key is
  sent only there; what was read is kept in the app's data folder.
- **Uploads:** only the files you choose with the upload button, into that folder, when the link allows it. Nothing
  is changed or deleted there.
- **Trips:** an Archmarshal folder can also be a sync folder (Settings → Sync, paste the link). Then the trips you sync
  to it are written there, and only over the version this computer last read: if someone saved in between, theirs is
  kept and you see the clash. Archmarshal keeps each replaced version in that drive's trash. The link stays in this
  computer's sync settings; it isn't put into the trips.

## Folders on your computer (optional)

A sync folder can also be a folder on your computer or a network drive. Trip files are written there and read from there;
whatever carries that folder further (OneDrive, iCloud, a network share) does so under its own terms.

## Other services the app talks to

To do its job the app sends the necessary parts of your requests directly from your computer to other services, each
under its own privacy policy:

- Maps, place search, routes, holidays, weather and similar lookups: the services listed in the
  [README](README.md#services-it-uses). They receive things like place names, coordinates and dates.
- Planning and the trip chat: the AI model you choose. A cloud model's provider receives the trip details needed for the
  answer (including those of a synced trip you're working on). A local model keeps them on your computer. On Google
  Gemini's free tier (a key without billing), Google may use your prompts and the answers to improve its products.
- Web research, if used: the search engine and the websites that are read.
- Optional features you switch on or set up, such as Google Drive photo folders and pictures from Wikimedia.
- Resting the mouse on a photo in the gallery sends where it was taken to OpenStreetMap, to show the place's name.
- Update checks: GitHub (can be switched off in Settings → Updates).

## Questions

Open an issue at <https://github.com/notetuwu/trip-planner/issues>.
