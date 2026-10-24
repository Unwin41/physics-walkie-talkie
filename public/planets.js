/*
 * Planet pixel art, bundled locally (space exam, levels 6-10).
 *
 * The quiz buttons used to show the same generic pixelarticons:planet glyph
 * for every option, so candidates were only told apart by their name. Each
 * planet now gets its own 40x40 pixel-art sprite (32px disk, Saturn has a
 * ring), and the sprite is drawn ABOVE the planet name so the two can never
 * be confused even in a room of kids.
 *
 * Source: "Pixel Planets" by Master484 (OpenGameArt), CC0 / Public Domain.
 * Local edits: palette swap to gray for Mercury, pixel ring composited for
 * Saturn. Crediting Master484 is optional per CC0 — see assets/planets/.
 */
(function () {
  'use strict';

  const PLANET_ART = {
    Mercury: 'assets/planets/mercury.png',
    Venus: 'assets/planets/venus.png',
    Earth: 'assets/planets/earth.png',
    Mars: 'assets/planets/mars.png',
    Jupiter: 'assets/planets/jupiter.png',
    Saturn: 'assets/planets/saturn.png',
    Uranus: 'assets/planets/uranus.png',
    Neptune: 'assets/planets/neptune.png',
    Pluto: 'assets/planets/pluto.png',
  };

  /**
   * Turn a quiz option button into a vertical "planet scan card": its own
   * pixel-art sprite on top, the planet's name written below it, so options
   * are visually distinct and can't be mixed up.
   *
   * Options unknown to the map (future level data) keep the generic icon.
   *
   * @param {HTMLElement} btn empty <button> (clean <img> + <span> into it)
   * @param {string} planetName quiz option text, e.g. "Jupiter"
   */
  function applyPlanetOption(btn, planetName) {
    const art = PLANET_ART[planetName];
    if (art) {
      const img = document.createElement('img');
      img.className = 'quiz-option-art';
      img.src = art;
      img.alt = planetName + ' pixel art';
      img.draggable = false;
      btn.appendChild(img);
    } else {
      const icon = document.createElement('iconify-icon');
      icon.setAttribute('icon', 'pixelarticons:planet');
      icon.className = 'quiz-option-icon';
      btn.appendChild(icon);
    }
    const name = document.createElement('span');
    name.className = 'quiz-option-name';
    name.textContent = planetName;
    btn.appendChild(name);
  }

  window.PW_PLANET_ART = PLANET_ART;
  window.PW_applyPlanetOption = applyPlanetOption;
})();
