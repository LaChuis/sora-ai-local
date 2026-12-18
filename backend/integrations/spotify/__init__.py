"""Integración de Spotify (Web API + OAuth PKCE)."""

from integrations.spotify.client import SpotifyApiError, SpotifyClient
from integrations.spotify.tools import SpotifyIntegration

__all__ = ["SpotifyApiError", "SpotifyClient", "SpotifyIntegration"]
