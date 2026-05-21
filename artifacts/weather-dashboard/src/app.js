/**
 * app.js — WeatherNow
 *
 * Real-time weather dashboard using the Open-Meteo API (no API key required).
 *
 * Architecture:
 *  - fetchGeocode(city)   → calls Geocoding API, returns lat/lon/name/country
 *  - fetchWeather(lat,lon) → calls Forecast API, returns parsed weather object
 *  - handleSearch()        → orchestrates fetch, error handling, and DOM render
 *  - renderWeather(data)   → writes weather data into the DOM
 *  - renderError(msg)      → writes user-facing error into the DOM
 *
 * Error handling strategy:
 *  - Network failures     → caught in try/catch, show friendly message
 *  - City not found       → geocoding returns empty results array
 *  - Non-OK HTTP status   → checked after every fetch(), thrown as Error
 *  - JSON parse errors    → caught in try/catch, surfaced to user
 *  - Empty inputs         → validated before fetch, shown inline
 */

"use strict";

// ── Constants ────────────────────────────────────────────────────────────────

const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const WEATHER_URL   = "https://api.open-meteo.com/v1/forecast";

const RECENT_KEY      = "weathernow_recent";
const MAX_RECENT      = 6;
const REQUEST_TIMEOUT = 8000; // ms

// ── WMO weather-code → description + emoji ───────────────────────────────────
// Reference: https://open-meteo.com/en/docs#weathervariables

const WMO_DESCRIPTIONS = {
  0:  ["Clear sky",              "☀️"],
  1:  ["Mainly clear",           "🌤️"],
  2:  ["Partly cloudy",          "⛅"],
  3:  ["Overcast",               "☁️"],
  45: ["Fog",                    "🌫️"],
  48: ["Depositing rime fog",    "🌫️"],
  51: ["Light drizzle",          "🌦️"],
  53: ["Moderate drizzle",       "🌦️"],
  55: ["Dense drizzle",          "🌧️"],
  61: ["Slight rain",            "🌧️"],
  63: ["Moderate rain",          "🌧️"],
  65: ["Heavy rain",             "🌧️"],
  71: ["Slight snowfall",        "🌨️"],
  73: ["Moderate snowfall",      "❄️"],
  75: ["Heavy snowfall",         "❄️"],
  77: ["Snow grains",            "🌨️"],
  80: ["Slight rain showers",    "🌦️"],
  81: ["Moderate rain showers",  "🌧️"],
  82: ["Violent rain showers",   "⛈️"],
  85: ["Slight snow showers",    "🌨️"],
  86: ["Heavy snow showers",     "❄️"],
  95: ["Thunderstorm",           "⛈️"],
  96: ["Thunderstorm with hail", "⛈️"],
  99: ["Thunderstorm with hail", "⛈️"],
};

function getWmoInfo(code) {
  return WMO_DESCRIPTIONS[code] ?? ["Unknown conditions", "🌡️"];
}

// ── DOM references ───────────────────────────────────────────────────────────

const form          = document.getElementById("search-form");
const cityInput     = document.getElementById("city-input");
const searchBtn     = document.getElementById("search-btn");
const errorBanner   = document.getElementById("search-error");
const errorText     = document.getElementById("error-message-text");
const loadingSection = document.getElementById("loading-section");
const weatherSection = document.getElementById("weather-section");
const recentSection  = document.getElementById("recent-section");
const recentList     = document.getElementById("recent-list");

// Weather display nodes
const cityDisplay    = document.getElementById("city-display");
const countryDisplay = document.getElementById("country-display");
const weatherIcon    = document.getElementById("weather-icon");
const weatherDesc    = document.getElementById("weather-description");
const weatherTime    = document.getElementById("weather-timestamp");

const valTemperature = document.getElementById("val-temperature");
const valFeelsLike   = document.getElementById("val-feels-like");
const valHumidity    = document.getElementById("val-humidity");
const valHumidityDesc = document.getElementById("val-humidity-desc");
const valWind        = document.getElementById("val-wind");
const valPrecip      = document.getElementById("val-precip");

// ── Utility: timeout-aware fetch ─────────────────────────────────────────────

/**
 * Wraps the native Fetch API with an AbortController-based timeout.
 * Throws a typed error so callers can distinguish network vs. timeout.
 *
 * @param {string} url
 * @param {number} [timeoutMs]
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, timeoutMs = REQUEST_TIMEOUT) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    return response;
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error("The request timed out. Please try again.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ── API layer ────────────────────────────────────────────────────────────────

/**
 * Resolves a city name to geographic coordinates via Open-Meteo Geocoding API.
 *
 * @param {string} city - User-supplied city name
 * @returns {Promise<{latitude: number, longitude: number, name: string, country: string, country_code: string}>}
 * @throws {Error} on network failure, bad HTTP status, or city not found
 */
async function fetchGeocode(city) {
  const params = new URLSearchParams({
    name:     city,
    count:    "1",
    language: "en",
    format:   "json",
  });

  const url = `${GEOCODING_URL}?${params}`;
  const response = await fetchWithTimeout(url);

  if (!response.ok) {
    // Handle explicit HTTP error codes
    if (response.status === 429) {
      throw new Error("Too many requests — please wait a moment and try again.");
    }
    if (response.status >= 500) {
      throw new Error(`The weather service is temporarily unavailable (HTTP ${response.status}). Please try again shortly.`);
    }
    throw new Error(`Geocoding request failed with status ${response.status}.`);
  }

  // Parse nested JSON safely
  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error("Received an unreadable response from the geocoding service.");
  }

  // results is an array; an empty array means the city was not found
  const results = json?.results;
  if (!Array.isArray(results) || results.length === 0) {
    throw new Error(`No city found matching "${city}". Check the spelling and try again.`);
  }

  const place = results[0];

  // Validate the shape of the result before using it
  if (
    typeof place.latitude  !== "number" ||
    typeof place.longitude !== "number" ||
    typeof place.name      !== "string"
  ) {
    throw new Error("Received incomplete location data. Please try a different city name.");
  }

  return {
    latitude:     place.latitude,
    longitude:    place.longitude,
    name:         place.name,
    country:      place.country      ?? "",
    country_code: place.country_code ?? "",
  };
}

/**
 * Fetches current weather conditions for a given lat/lon pair.
 *
 * @param {number} latitude
 * @param {number} longitude
 * @returns {Promise<{temperature: number, feelsLike: number, humidity: number, windSpeed: number, precipitation: number, weatherCode: number, time: string}>}
 * @throws {Error} on network failure, bad HTTP status, or malformed JSON
 */
async function fetchWeather(latitude, longitude) {
  const params = new URLSearchParams({
    latitude:          String(latitude),
    longitude:         String(longitude),
    current:           "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,precipitation,weather_code",
    wind_speed_unit:   "kmh",
    temperature_unit:  "celsius",
    timezone:          "auto",
  });

  const url = `${WEATHER_URL}?${params}`;
  const response = await fetchWithTimeout(url);

  if (!response.ok) {
    if (response.status === 429) {
      throw new Error("Rate limit reached — please wait a moment and try again.");
    }
    if (response.status >= 500) {
      throw new Error(`Weather service error (HTTP ${response.status}). Please try again shortly.`);
    }
    throw new Error(`Weather request failed with status ${response.status}.`);
  }

  // Safely parse nested JSON structure
  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error("Received an unreadable weather response. Please try again.");
  }

  // Deep-traverse the nested JSON: json.current.{variable}
  const current = json?.current;
  if (!current || typeof current !== "object") {
    throw new Error("Weather data is missing or in an unexpected format.");
  }

  const vars = current;

  // Validate every field we will display before rendering
  const temperature   = vars.temperature_2m;
  const feelsLike     = vars.apparent_temperature;
  const humidity      = vars.relative_humidity_2m;
  const windSpeed     = vars.wind_speed_10m;
  const precipitation = vars.precipitation;
  const weatherCode   = vars.weather_code;
  const time          = vars.time ?? null;

  if (
    typeof temperature   !== "number" ||
    typeof feelsLike     !== "number" ||
    typeof humidity      !== "number" ||
    typeof windSpeed     !== "number" ||
    typeof precipitation !== "number" ||
    typeof weatherCode   !== "number"
  ) {
    throw new Error("Some weather fields are missing from the response. Please try again.");
  }

  return { temperature, feelsLike, humidity, windSpeed, precipitation, weatherCode, time };
}

// ── UI state helpers ─────────────────────────────────────────────────────────

function showLoading() {
  hideError();
  weatherSection.hidden  = true;
  loadingSection.hidden  = false;
  loadingSection.setAttribute("aria-busy", "true");
  searchBtn.disabled     = true;
  cityInput.setAttribute("aria-invalid", "false");
}

function hideLoading() {
  loadingSection.hidden = true;
  loadingSection.setAttribute("aria-busy", "false");
  searchBtn.disabled    = false;
}

function showError(message) {
  errorText.textContent = message;
  errorBanner.hidden    = false;
  cityInput.setAttribute("aria-invalid", "true");
  cityInput.focus();
}

function hideError() {
  errorBanner.hidden = true;
  cityInput.setAttribute("aria-invalid", "false");
  errorText.textContent = "";
}

// ── Render weather ───────────────────────────────────────────────────────────

/**
 * Writes all weather metrics into the DOM using the parsed data objects.
 *
 * @param {{ geo: object, weather: object }} data
 */
function renderWeather({ geo, weather }) {
  const [description, emoji] = getWmoInfo(weather.weatherCode);

  // City header
  cityDisplay.textContent    = geo.name;
  countryDisplay.textContent = geo.country ? `, ${geo.country}` : "";
  weatherIcon.textContent    = emoji;
  weatherDesc.textContent    = description;

  // Timestamp — format the ISO string returned by the API
  if (weather.time) {
    const dt = new Date(weather.time.replace("T", " "));
    const formatted = isNaN(dt.getTime())
      ? weather.time
      : dt.toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        });
    weatherTime.textContent = `Updated ${formatted}`;
  } else {
    weatherTime.textContent = "";
  }

  // Core metrics
  valTemperature.textContent = Math.round(weather.temperature);
  valFeelsLike.textContent   = `Feels like ${Math.round(weather.feelsLike)}°C`;
  valHumidity.textContent    = Math.round(weather.humidity);

  const humidityDesc =
    weather.humidity >= 80 ? "Very humid"  :
    weather.humidity >= 60 ? "Humid"       :
    weather.humidity >= 40 ? "Comfortable" :
    weather.humidity >= 20 ? "Dry"         : "Very dry";
  valHumidityDesc.textContent = humidityDesc;

  valWind.textContent   = Math.round(weather.windSpeed);
  valPrecip.textContent = weather.precipitation.toFixed(1);

  // Show results section, hide loading
  weatherSection.hidden = false;
}

// ── Recent searches ──────────────────────────────────────────────────────────

function loadRecent() {
  try {
    const stored = localStorage.getItem(RECENT_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
}

function saveRecent(cityName) {
  const recent  = loadRecent().filter(c => c.toLowerCase() !== cityName.toLowerCase());
  const updated = [cityName, ...recent].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(updated));
  } catch {
    // Storage quota exceeded — silently ignore
  }
  renderRecent();
}

function renderRecent() {
  const recent = loadRecent();
  if (recent.length === 0) {
    recentSection.hidden = true;
    return;
  }

  recentSection.hidden = false;
  recentList.innerHTML = "";

  recent.forEach(city => {
    const li  = document.createElement("li");
    li.className = "recent-item";

    const btn = document.createElement("button");
    btn.type      = "button";
    btn.className = "recent-btn";
    btn.textContent = city;
    btn.setAttribute("aria-label", `Search weather for ${city}`);

    btn.addEventListener("click", () => {
      cityInput.value = city;
      handleSearch();
    });

    li.appendChild(btn);
    recentList.appendChild(li);
  });
}

// ── Main search handler ──────────────────────────────────────────────────────

/**
 * Orchestrates the full search flow:
 *   1. Validate input
 *   2. Show loading state
 *   3. Geocode city name → lat/lon
 *   4. Fetch weather data
 *   5. Render results or show error
 */
async function handleSearch() {
  const query = cityInput.value.trim();

  // Client-side validation — no need to hit the network
  if (!query) {
    showError("Please enter a city name before searching.");
    cityInput.focus();
    return;
  }

  if (query.length < 2) {
    showError("City name must be at least 2 characters long.");
    cityInput.focus();
    return;
  }

  showLoading();

  try {
    // Step 1: Resolve city name to coordinates
    const geo = await fetchGeocode(query);

    // Step 2: Fetch live weather for those coordinates
    const weather = await fetchWeather(geo.latitude, geo.longitude);

    hideLoading();

    // Step 3: Render results into the DOM
    renderWeather({ geo, weather });

    // Step 4: Persist to recent searches
    saveRecent(geo.name);

  } catch (err) {
    hideLoading();

    // Distinguish network connectivity issues from application errors
    const isOffline = !navigator.onLine;
    if (isOffline) {
      showError("You appear to be offline. Please check your internet connection and try again.");
    } else if (err instanceof TypeError && err.message.includes("fetch")) {
      // TypeError from fetch usually means a network-level failure
      showError("Unable to reach the weather service. Please check your connection and try again.");
    } else {
      // Surface the specific message from our Error instances
      showError(err.message || "An unexpected error occurred. Please try again.");
    }
  }
}

// ── Event listeners ──────────────────────────────────────────────────────────

form.addEventListener("submit", (event) => {
  event.preventDefault();
  handleSearch();
});

// Clear error state as soon as the user starts typing again
cityInput.addEventListener("input", () => {
  if (errorBanner.hidden === false) {
    hideError();
  }
});

// Keyboard shortcut: pressing Escape clears the input and hides results
cityInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    cityInput.value      = "";
    weatherSection.hidden = true;
    hideError();
  }
});

// ── Initialise ───────────────────────────────────────────────────────────────

renderRecent();

// Auto-search if a city was already typed (e.g. after page reload)
if (cityInput.value.trim()) {
  handleSearch();
}
