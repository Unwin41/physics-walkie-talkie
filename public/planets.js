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

  /**
   * One-line scanner file per planet, shown in the verdict modal after every
   * pick. A wrong pick only describes the planet that was chosen, so it never
   * names the right answer — it hands the pair figures to compare instead.
   */
  const PLANET_FACTS = {
    Mercury: 'Mercury is the 1st planet from the Sun, 4,879 km wide (about 2/5 of Earth), with no moons.',
    Venus: 'Venus is the 2nd planet from the Sun, 12,104 km wide (almost Earth-sized), with no moons; its thick clouds trap heat at about 464 °C.',
    Earth: 'Earth is the 3rd planet from the Sun, 12,742 km wide, with 1 moon.',
    Mars: 'Mars is the 4th planet from the Sun, 6,779 km wide (about half of Earth), with 2 small moons.',
    Jupiter: 'Jupiter is the 5th planet from the Sun, 139,820 km wide (about 11 Earths), with more than 90 moons.',
    Saturn: 'Saturn is the 6th planet from the Sun, 116,460 km wide (about 9 Earths), with bright rings and more than 270 moons.',
    Uranus: 'Uranus is the 7th planet from the Sun, 50,724 km wide (about 4 Earths), with more than 25 moons; it spins on its side.',
    Neptune: 'Neptune is the 8th planet from the Sun, 49,244 km wide (about 4 Earths), with 16 moons.',
    Pluto: 'Pluto is a dwarf planet beyond Neptune, 2,377 km wide (smaller than our Moon), with 5 moons.'
  };

  /** Scanner file line for a planet, or '' for names not in the table. */
  function planetFact(planetName) {
    return PLANET_FACTS[planetName] || '';
  }

  /** Fisher–Yates copy: each attempt shows the candidates in a new order. */
  function shuffled(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  window.PW_PLANET_ART = PLANET_ART;
  window.PW_applyPlanetOption = applyPlanetOption;
  window.PW_planetFact = planetFact;
  window.PW_shuffled = shuffled;
})();
