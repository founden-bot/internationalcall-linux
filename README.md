# International Call for Linux

The Linux app of [InternationalCall.co](https://internationalcall.co): call landlines and mobiles in more than 200
countries from your computer, and pay by the minute. It is in the [Snap Store](https://snapcraft.io/international-call):

```
sudo snap install international-call
```

- **What it is:** the site's own dialer in a window (Electron), so the app always runs the same calling the site runs.
  Native here: `tel:`, `callto:` and `skype:` links with a phone number open in the dialer, the computer stays awake
  during a call, closing the window during a call asks first, and other websites open in your own browser.
- **Build:** `.github/workflows/build.yml` builds the snap for amd64 and arm64 on every push, installs it on Ubuntu, opens
  it with a microphone that plays a tone (`ci/check.sh`) and publishes both as a release.
- **Check the store's version:** `store.yml`, run by hand, installs the app from the Snap Store on a fresh Ubuntu and opens it the same way.
- **Electron:** the version in `ci/electron-version`, downloaded from Electron's own release and checked against its sums.

Prices, supported countries and help: <https://internationalcall.co>. Questions: hello@internationalcall.co.

The code is under the MIT licence; the names and the logo are not part of it.
