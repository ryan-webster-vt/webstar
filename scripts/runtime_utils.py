import os
from pathlib import Path

SEASON_END_YEAR = 2027


def get_repo_root() -> Path:
    """Return the repository root, allowing an environment override for containers."""
    env_root = os.getenv("WEBSTAR_ROOT")
    if env_root:
        return Path(env_root).expanduser().resolve()
    return Path(__file__).resolve().parent.parent


def resolve_repo_path(*parts: str | os.PathLike[str]) -> Path:
    """Resolve a path relative to the repository root, preserving absolute paths."""
    if not parts:
        return get_repo_root()

    first = Path(parts[0])
    if first.is_absolute():
        return Path(*parts)

    return get_repo_root().joinpath(*map(str, parts))
