import re
import time
from collections.abc import AsyncIterator
from urllib.parse import quote, urlsplit

import httpx
import jwt

from app.core.config import Settings

API = "https://api.github.com"
GATE_CONTEXT = "PR Guard / Risk review"
FINDING_MARKER = re.compile(r"<!-- pr-guard:finding:(\d+) -->")
FINDING_LINK = re.compile(r"<!-- pr-guard:link:(\d+) -->")


class DiffTooLarge(ValueError):
    pass


class GitHub:
    def __init__(self, client: httpx.AsyncClient, settings: Settings):
        self.client = client
        self.settings = settings

    def app_token(self) -> str:
        now = int(time.time())
        return jwt.encode(
            {"iat": now - 60, "exp": now + 540, "iss": self.settings.github_app_id},
            self.settings.private_key(),
            algorithm="RS256",
        )

    @staticmethod
    def headers(token: str, accept: str = "application/vnd.github+json") -> dict[str, str]:
        return {"Authorization": f"Bearer {token}", "Accept": accept, "X-GitHub-Api-Version": "2026-03-10"}

    async def request(self, method: str, path: str, token: str, **kwargs) -> httpx.Response:
        response = await self.client.request(method, API + path, headers=self.headers(token), **kwargs)
        response.raise_for_status()
        return response

    async def pages(self, path: str, token: str, key: str | None = None) -> AsyncIterator[dict]:
        page = 1
        while True:
            response = await self.request("GET", path, token, params={"page": page, "per_page": 100})
            payload = response.json()
            yield_items = payload[key] if key else payload
            for item in yield_items:
                yield item
            if "next" not in response.links:
                return
            page += 1

    async def exchange_code(self, code: str, verifier: str) -> str:
        response = await self.client.post(
            "https://github.com/login/oauth/access_token", headers={"Accept": "application/json"},
            data={
                "client_id": self.settings.github_client_id,
                "client_secret": self.settings.github_client_secret.get_secret_value(),
                "code": code, "redirect_uri": self.settings.github_callback_url, "code_verifier": verifier,
            },
        )
        response.raise_for_status()
        token = response.json().get("access_token")
        if not token:
            raise ValueError("GitHub declined the authorization exchange")
        return token

    async def installation_token(self, installation_id: int, repository_id: int | None = None) -> str:
        payload = {"repository_ids": [repository_id]} if repository_id is not None else {}
        response = await self.request(
            "POST", f"/app/installations/{installation_id}/access_tokens", self.app_token(), json=payload
        )
        return response.json()["token"]

    @staticmethod
    def repo_path(full_name: str) -> str:
        return "/repos/" + "/".join(quote(part, safe="") for part in full_name.split("/"))

    async def installation_repositories(self, installation_id: int) -> list[dict]:
        token = await self.installation_token(installation_id)
        return [repo async for repo in self.pages("/installation/repositories", token, "repositories")]

    async def pull(self, repo: str, number: int, token: str) -> dict:
        return (await self.request("GET", f"{self.repo_path(repo)}/pulls/{number}", token)).json()

    async def read_text(self, path: str, token: str, accept: str, max_bytes: int, **kwargs) -> str:
        async with self.client.stream("GET", API + path, headers=self.headers(token, accept), **kwargs) as response:
            response.raise_for_status()
            data = bytearray()
            async for chunk in response.aiter_bytes():
                data.extend(chunk)
                if len(data) > max_bytes:
                    raise DiffTooLarge("GitHub content exceeded the analysis size limit")
        return data.decode("utf-8", errors="replace")

    async def pull_diff(self, repo: str, number: int, token: str) -> str:
        return await self.read_text(
            f"{self.repo_path(repo)}/pulls/{number}", token, "application/vnd.github.diff",
            self.settings.github_diff_max_bytes,
        )

    async def pull_commit_messages(self, repo: str, number: int, token: str, limit: int = 12) -> list[str]:
        response = await self.request(
            "GET", f"{self.repo_path(repo)}/pulls/{number}/commits", token, params={"per_page": limit},
        )
        return [item["commit"]["message"] for item in response.json()[:limit]]

    async def react_to_comment(self, repo: str, comment_id: int, token: str) -> None:
        await self.request(
            "POST", f"{self.repo_path(repo)}/issues/comments/{comment_id}/reactions", token, json={"content": "eyes"},
        )

    async def slash_reply_exists(self, repo: str, number: int, comment_id: int, token: str) -> bool:
        marker = f"<!-- pr-guard:slash:{comment_id} -->"
        bot_login = f"{self.settings.github_app_slug}[bot]".casefold()
        async for comment in self.pages(f"{self.repo_path(repo)}/issues/{number}/comments", token):
            author = comment.get("user") or {}
            if (author.get("type") == "Bot" and author.get("login", "").casefold() == bot_login
                    and (comment.get("body") or "").startswith(marker)):
                return True
        return False

    async def post_slash_reply(self, repo: str, number: int, comment_id: int, token: str, markdown: str) -> None:
        await self.request(
            "POST", f"{self.repo_path(repo)}/issues/{number}/comments", token,
            json={"body": f"<!-- pr-guard:slash:{comment_id} -->\n{markdown}"},
        )

    async def file_text(self, repo: str, path: str, sha: str, token: str) -> str | None:
        try:
            return await self.read_text(
                f"{self.repo_path(repo)}/contents/{quote(path, safe='/')}", token,
                "application/vnd.github.raw+json", 200_000, params={"ref": sha},
            )
        except DiffTooLarge:
            return None
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code in {403, 404, 422}:
                return None
            raise

    async def publish_review(
        self, repo: str, number: int, sha: str, token: str, markdown: str, comments: list[dict], *, request_changes: bool,
    ) -> tuple[str, bool]:
        path = f"{self.repo_path(repo)}/pulls/{number}/reviews"
        expected_login = f"{self.settings.github_app_slug}[bot]".casefold()
        marker = f"<!-- pr-guard:review:{sha} -->"
        body = f"{marker}\n{markdown}"
        review = None
        async for candidate in self.pages(path, token):
            author = candidate.get("user") or {}
            if (author.get("type") == "Bot" and author.get("login", "").casefold() == expected_login
                    and (candidate.get("body") or "").startswith(marker)):
                review = candidate
                break
        if review is None:
            payload = {
                "commit_id": sha, "body": body, "event": "REQUEST_CHANGES" if request_changes else "COMMENT",
                "comments": comments,
            }
            try:
                review = (await self.request("POST", path, token, json=payload)).json()
            except httpx.HTTPStatusError as exc:
                if not comments or exc.response.status_code != 422:
                    raise
                if (await self.pull(repo, number, token))["head"]["sha"] != sha:
                    raise
                # Keep the findings in a summary if GitHub rejects a diff location.
                review = (await self.request("POST", path, token, json={**payload, "comments": []})).json()

        links = {}
        review_path = f"{path}/{int(review['id'])}"
        if comments:
            expected_path = f"{self.repo_path(repo).removeprefix('/repos')}/pull/{number}"
            async for comment in self.pages(f"{review_path}/comments", token):
                finding = FINDING_MARKER.search(comment.get("body") or "")
                url = urlsplit(comment.get("html_url") or "")
                if (finding and url.scheme == "https" and url.netloc == "github.com"
                        and url.path.casefold() == expected_path.casefold()
                        and re.fullmatch(r"discussion(?:_r|-diff-)\d+", url.fragment)):
                    links[finding[1]] = url.geturl()
        summary = FINDING_LINK.sub(
            lambda match: f"[View discussion]({links[match[1]]})" if match[1] in links else "—",
            markdown,
        )
        linked_body = f"{marker}\n{summary}"
        if (review.get("body") or body) != linked_body:
            await self.request("PUT", review_path, token, json={"body": linked_body})
        return summary, review.get("state") == "CHANGES_REQUESTED"

    async def publish_gate(self, repo: str, sha: str, token: str, failed: bool, target_url: str) -> None:
        await self.request(
            "POST", f"{self.repo_path(repo)}/statuses/{quote(sha, safe='')}", token,
            json={
                "context": GATE_CONTEXT, "state": "failure" if failed else "success", "target_url": target_url,
                "description": "High risk findings require review" if failed else "PR Guard analysis passed",
            },
        )
