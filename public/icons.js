/*
 * pixelarticons, bundled locally.
 *
 * The game used to pull the 2.1.0 iconify-icon web component from
 * code.iconify.design. That is a single point of failure: on itch.io the game
 * runs inside a sandboxed iframe, and any offline / blocked-CDN visitor got a
 * page full of invisible <iconify-icon> placeholders (they have no intrinsic
 * size until the component upgrades them). Every glyph the UI uses is inlined
 * here as SVG markup instead, exposed through a drop-in <iconify-icon>
 * custom element so no template has to change.
 *
 * Icons: pixelarticons by Gerrit Halfmann (MIT). Regenerate with:
 *   curl "https://api.iconify.design/pixelarticons.json?icons=<names>"
 */
(function () {
  "use strict";

  var VIEWBOX = "0 0 24 24";
  var ICONS = {
    "arrow-right": "<g fill=\"currentColor\"><path d=\"M4 11v2h16v-2zm12 2v2h2v-2zm-2 2v2h2v-2zm-2 2v2h2v-2zm4-6V9h2v2z\"/><path d=\"M14 15V7h2v8zm-2 2V5h2v12z\"/></g>",
    "book-open": "<path fill=\"currentColor\" d=\"M2 3h9v2H2zM0 19h11v2H0zM13 3h9v2h-9zm0 16h11v2H13zM11 5h2v18h-2zM0 5h2v14H0zm22 0h2v14h-2zm-7 2h5v2h-5zm0 4h5v2h-5zm0 4h2v2h-2z\"/>",
    "check": "<path fill=\"currentColor\" d=\"M10 18H8v-2h2zm-2-2H6v-2h2zm4-2v2h-2v-2zm-6 0H4v-2h2zm8 0h-2v-2h2zm2-2h-2v-2h2zm2-2h-2V8h2zm2-2h-2V6h2z\"/>",
    "clock": "<path fill=\"currentColor\" d=\"M6 2h12v2H6zM2 6h2v12H2zm18 0h2v12h-2zm-2-2h2v2h-2zM4 4h2v2H4zm2 18h12v-2H6zm12-2h2v-2h-2zM4 20h2v-2H4zm7-14h2v7h-2zm2 7h2v2h-2zm2 2h2v2h-2z\"/>",
    "copy": "<path fill=\"currentColor\" d=\"M8 6h12v2H8zM4 2h12v2H4zm2 6h2v12H6zM2 4h2v12H2zm6 16h12v2H8zM20 8h2v12h-2zm-4-4h2v2h-2zM4 16h2v2H4z\"/>",
    "grid-3x3": "<g fill=\"currentColor\"><path d=\"M4 2h16v2H4zm0 18h16v2H4zM2 4h2v16H2zm18 0h2v16h-2zM4 8h16v2H4zm0 6h16v2H4z\"/><path d=\"M8 4h2v16H8zm6 0h2v16h-2z\"/></g>",
    "info-box": "<path fill=\"currentColor\" d=\"M4 2h16v2H4zm0 18h16v2H4zM2 4h2v16H2zm18 0h2v16h-2zm-9 5h2V7h-2zm0 8h2v-6h-2z\"/>",
    "message": "<path fill=\"currentColor\" d=\"M20 2H4v2h16zm0 14H6v2h14zm2-12h-2v12h2zM4 4H2v18h2zm2 14H4v2h2z\"/>",
    "notebook": "<g fill=\"currentColor\"><path d=\"M6 2h14v2H6zm0 18h14v2H6zM20 4h2v16h-2zM4 4h2v16H4z\"/><path d=\"M2 7h6v2H2zm0 4h6v2H2zm0 4h6v2H2zM16 4h2v16h-2z\"/></g>",
    "planet": "<g fill=\"currentColor\"><path d=\"M9 3h6v2H9zM7 5h2v2H7zm8 0h2v2h-2zM5 7h2v8H5zm12 0h2v8h-2zM7 15h2v2H7zm8 0h2v2h-2zM9 17h6v2H9z\"/><path d=\"M2 13h3v2H2zm17 0h3v2h-3zM4 15h2v2H4zm14 0h2v2h-2z\"/></g>",
    "play": "<path fill=\"currentColor\" d=\"M15 11h-2V9h2zm0 4h-2v-2h2zm-2 2h-2v-2h2zm0-8h-2V7h2zm-2-2H9V5h2zM9 21H7V3h2zm6-8h2v-2h-2zm-6 4h2v2H9z\"/>",
    "radio": "<path fill=\"currentColor\" d=\"M11 9h2v2h-2zm0 4h2v2h-2zm-2-2h2v2H9zm4 0h2v2h-2zm6-2h-2v6h2zM5 9h2v6H5zm18-2h-2v10h2zM1 7h2v10H1zm16 0h-2v2h2zM7 7h2v2H7zm14-2h-2v2h2zM3 5h2v2H3zm14 10h-2v2h2zM7 15h2v2H7zm14 2h-2v2h2zM3 17h2v2H3z\"/>",
    "reload": "<g fill=\"currentColor\"><path d=\"M16 4h2v6h-2zm-2-2h2v2h-2zm0 2h2v8h-2zM4 8H2v5h2z\"/><path d=\"M4 6h16v2H4zm4 14H6v-6h2zm2 2H8v-2h2zm0-2H8v-8h2zm10-4h2v-5h-2z\"/><path d=\"M20 18H4v-2h16z\"/></g>",
    "repeat": "<g fill=\"currentColor\"><path d=\"M17 5h2v2h-2zM5 17h2v2H5zm6-14h2v6h-2zM9 1h2v8H9zm0 8h2v2H9zm10 8H9v2h10zM5 7H3v10h2z\"/><path d=\"M13 15h-2v6h2zm2-2h-2v8h2zm0 8h-2v2h2zM5 5h10v2H5zm14 12h2V7h-2z\"/></g>",
    "send": "<path fill=\"currentColor\" d=\"M4 19h4v2H2v-8h2zm8 0H8v-2h4zm4-2h-4v-2h4zm4-2h-4v-2h4zm-10-2H4v-2h6zm12 0h-2v-2h2zM8 5H4v6H2V3h6zm12 6h-4V9h4zm-4-2h-4V7h4zm-4-2H8V5h4z\"/>",
    "speed-medium": "<path fill=\"currentColor\" d=\"M5 19H3v-2h2zm16 0h-2v-2h2zM3 17H1v-6h2zm11 0h-4v-4h1V5h2v8h1zm9 0h-2v-6h2zM5 11H3V9h2zm16 0h-2V9h2zM9 9H5V7h4zm10 0h-4V7h4z\"/>",
    "sun": "<path fill=\"currentColor\" d=\"M13 22h-2v-3h2zm-6-3H5v-2h2zm12 0h-2v-2h2zm-4-2H9v-2h6zm-6-2H7V9h2zm8 0h-2V9h2zM5 13H2v-2h3zm17 0h-3v-2h3zm-7-4H9V7h6zM7 7H5V5h2zm12 0h-2V5h2zm-6-2h-2V2h2z\"/>",
    "tools": "<path fill=\"currentColor\" d=\"M9 22H7v-2h2zm12-6h2v6h-6v-6h2v-6h2zm-2 2v2h2v-2zM7 20H5v-8h2zm4 0H9v-8h2zm-6-8H3v-2h2zm8 0h-2v-2h2zM3 10H1V4h2zm12 0h-2V4h2zm4 0h-2V4h2zm4 0h-2V4h2zM7 6h2V2h4v2h-2v4H5V4H3V2h4zm14-2h-2V2h2z\"/>",
    "trending": "<path fill=\"currentColor\" d=\"M3 4h2v14h16v2H3zm6 10H7v2h2zm2-2v2H9v-2zm2 0v-2h-2v2zm2 0h-2v2h2zm2-2h-2v2h2zm2-2v2h-2V8zm0 0V6h2v2z\"/>",
    "tv": "<path fill=\"currentColor\" d=\"M4 3h16v2H4zM2 5h2v10H2zm2 10h16v2H4zM20 5h2v10h-2zM6 19h12v2H6zm3-2h2v2H9zm4 0h2v2h-2z\"/>",
    "volume-2": "<path fill=\"currentColor\" d=\"M13 22h-2v-2H9v-2h2V6H9V4h2V2h2zm-4-4H7v-2h2zm10 0h-4v-2h4zM7 10H5v4h2v2H3V8h4zm14 6h-2V8h2zm-4-2h-2v-4h2zM9 8H7V6h2zm10 0h-4V6h4z\"/>",
    "volume-x": "<path fill=\"currentColor\" d=\"M13 22h-2v-2H9v-2h2V6H9V4h2V2h2zm-4-4H7v-2h2zm-2-8H5v4h2v2H3V8h4zm10.001 5.224h-2v-2H17v-2h-1.999v-2h2v2H19v2h-1.999zm3.999 0h-2v-2h2zm0-4h-2v-2h2zM9 8H7V6h2z\"/>",
    "x": "<path fill=\"currentColor\" d=\"M6 20H4v-2h2zm14-2h2v2h-6v-2h2v-2h2zM8 18H6v-2h2zm8 0h-2v-2h2zm-6-2H8v-2h2zm4 0h-2v-2h2zm4 0h-2v-2h2zm-6-2h-2v-2h2zm4 0h-2v-2h2zm-6-2H8v-2h2zm4 0h-2v-2h2zm-6-2H6V8h2zm4 0h-2V8h2zm4 0h-2V8h2zM8 6H6v2H4V6H2V4h6zm2 2H8V6h2zm8 0h-2V6h2zm2-2h-2V4h2z\"/>"
  };

  var CSS =
    "iconify-icon{display:inline-block;width:1em;height:1em;line-height:1;" +
    "vertical-align:-0.125em;flex:none}" +
    "iconify-icon>svg{display:block;width:100%;height:100%}";

  function injectStyles() {
    if (document.getElementById("pixel-icons-style")) return;
    var style = document.createElement("style");
    style.id = "pixel-icons-style";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function svgMarkup(name) {
    var body = ICONS[name];
    if (!body) return "";
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + VIEWBOX +
      '" fill="currentColor" aria-hidden="true" focusable="false">' +
      body + "</svg>"
    );
  }

  var Icon = /** @class */ (function () {
    function klass() {
      var el = Reflect.construct(HTMLElement, [], klass);
      return el;
    }
    klass.prototype = Object.create(HTMLElement.prototype);
    klass.prototype.constructor = klass;
    Object.setPrototypeOf(klass, HTMLElement);

    klass.prototype.connectedCallback = function () {
      injectStyles();
      this.render();
    };
    klass.prototype.attributeChangedCallback = function () {
      this.render();
    };
    klass.prototype.render = function () {
      var name = (this.getAttribute("icon") || "").split(":").pop();
      var markup = svgMarkup(name);
      if (markup === this._rendered) return;
      this._rendered = markup;
      this.innerHTML = markup;
      // Icons sit next to visible text, so they are decorative by default:
      // announcing "check" or "send" beside every label was noise. An icon
      // given its own aria-label is the only name its control has, so it
      // stays an image a screen reader reads.
      if (this.hasAttribute("aria-label")) {
        this.setAttribute("role", "img");
      } else {
        this.setAttribute("aria-hidden", "true");
      }
    };
    Object.defineProperty(klass, "observedAttributes", {
      get: function () { return ["icon"]; }
    });
    return klass;
  })();

  if (!window.customElements.get("iconify-icon")) {
    window.customElements.define("iconify-icon", Icon);
  }

  // Lets tests assert the bundle is complete instead of trusting the CDN.
  window.PixelIcons = {
    names: function () { return Object.keys(ICONS); },
    has: function (name) { return Object.prototype.hasOwnProperty.call(ICONS, name); }
  };
})();
