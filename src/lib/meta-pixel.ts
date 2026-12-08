export function installationCode(pixelId: string) {
  return `<script>
(function (window, document) {
  var initialized = false;
  var pageViewSent = false;

  window.setPeerAutomateMarketingConsent = function (granted) {
    if (granted !== true) {
      if (initialized) window.fbq('consent', 'revoke');
      return;
    }

    if (!window.fbq) {
      var fbq = window.fbq = function () {
        if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments);
        else fbq.queue.push(arguments);
      };
      window._fbq = window._fbq || fbq;
      fbq.push = fbq;
      fbq.loaded = true;
      fbq.version = '2.0';
      fbq.queue = [];

      var script = document.createElement('script');
      script.async = true;
      script.src = 'https://connect.facebook.net/en_US/fbevents.js';
      document.head.appendChild(script);
    }

    window.fbq('consent', 'grant');
    if (!initialized) {
      window.fbq('init', '${pixelId}');
      initialized = true;
    }
    if (!pageViewSent) {
      window.fbq('trackSingle', '${pixelId}', 'PageView');
      pageViewSent = true;
    }
  };
})(window, document);
</script>`;
}
