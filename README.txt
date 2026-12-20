Deny Everything
===============

Deny Everything looks for cookie banners in Firefox, rejects optional
tracking and checks the result when a consent platform exposes it. It
can also object to legitimate interests on separate vendor screens.

Get it
------

    Firefox Add-ons
    https://addons.mozilla.org/firefox/addon/deny-everything/

    GitHub builds and screenshots
    https://github.com/SmallyBoii/DenyEverything/releases/latest

    The store manages the signed version. Store and GitHub versions may
    differ. The ZIP on GitHub is unsigned. For a temporary desktop test,
    open about:debugging, choose This Firefox, then Load Temporary Add-on
    and select the ZIP. Firefox removes it on restart.

    The alternative deny-everything.user.js runs in a userscript manager.
    It shares the page engine and offers menu commands. The popup, toolbar,
    header setting and receipt history require the Firefox extension.
    Use one edition at a time to avoid competing clicks.

    Minimum Firefox versions are 140 on desktop and 142 on Android.
    This release was tested on desktop. Screenshots in Docs/screenshots
    show the Firefox popup with fictional receipt data.

Read the result
---------------

    Verified
        The consent platform returned a readable decision without positive
        flags in the categories checked. This cannot prove what a server
        does with data or prevent every form of tracking.

    Closed, unverified
        The dialog disappeared without a usable confirmation.

    Needs review
        A choice remained active, a control was ambiguous, the page did
        not respond or there was no safe way to finish. Open Page receipts
        for the reason. Allowed flags count positive fields, not companies.
        A dash means no reliable count is available.

    Watching for banners
        The extension has no result for this page yet. It remains available
        for banners that appear later.

Settings
--------

    Site rules lets you choose detailed handling or direct refusal.
    Scan again retries the active tab without a refresh. Pausing banner
    handling does not undo a choice already saved by a website.

    Global Privacy Control is off by default. When enabled with protection
    on, it adds Sec-GPC to eligible web requests across sites, including
    sites where banner handling is paused. It does not change Firefox's
    built-in setting. Sites determine how to respond.

    History is optional and local. It can keep up to 100 hostnames and
    receipt details, without URL paths or query strings. Private tabs are
    excluded from persistent history and totals. Site rules, counters and
    preferences stay in extension storage. Current tab receipts use session
    storage. No analytics, account or remote reporting service is used.

Limits
------

    A site can ignore a refusal, replace its dialog or require a subscription.
    The extension does not purchase access. Check the receipt on important
    sites. The 36 rules are detection patterns, not a guarantee of success
    on every site that uses a particular provider.

Development
-----------

    JavaScript sources are packaged without transpilation or minification.
    Use Node 24, desktop Firefox, geckodriver and PowerShell on Windows.

    npm install
    npm run test:unit
    npm run test:e2e
    npm run build
    npm run build:userscript
    npm run test:userscript
    npm run lint

    The Firefox fixtures run on loopback. The userscript tests inject the
    built script with and without a userscript manager API stand-in. The
    packaged ZIP and userscript are written under dist.

License
-------

    Smally Public License 1.0. Free to use, including at work. Public source
    and a change record are required for modified distributions. Commercial
    offerings require substantial improvements. Read LICENSE for the terms.
    Earlier MIT rights remain in effect. See Licenses/Previous-MIT.txt.
