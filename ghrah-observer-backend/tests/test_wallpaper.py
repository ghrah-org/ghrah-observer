# SPDX-License-Identifier: Apache-2.0
from aiohttp.test_utils import TestClient, TestServer
from ghrah_observer_backend.server import application
from registry_fixture import Registry


async def test_shell_serves_only_packaged_wallpapers(tmp_path):
    shell = tmp_path / "shell"
    shell.mkdir()
    asset = "wall-blue-mystic.webp"
    (shell / asset).write_bytes(b"image")
    (shell / "wall-personal.webp").touch()
    (shell / "wall-pink-house.webp").symlink_to(shell / asset)
    async with TestClient(TestServer(application(Registry(None, {}), shell))) as client:
        response = await client.get("/shell/" + asset)
        assert response.status == 200
        assert response.content_type == "image/webp"
        assert await response.read() == b"image"
        for name in (
            "wall-blue-mystic-small.webp",
            "wall-personal.webp",
            "wall-pink-house.webp",
            "sub/" + asset,
        ):
            assert (await client.get("/shell/" + name)).status == 404
