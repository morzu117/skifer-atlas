"""Concurrence sur le stockage partagé de l'hébergeur local."""

import json
import multiprocessing
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from skifer_atlas.githost.local import LocalHost


def test_lecteur_ne_voit_jamais_ecriture_partielle(tmp_path, monkeypatch):
    host = LocalHost(tmp_path / "depot.git")
    host._save({"number": 1, "body": "initial"})
    path = host._path(1)
    original = Path.write_text
    invalid = []
    reading = threading.Event()
    stop = threading.Event()
    observed_truncation = threading.Event()

    def read():
        while not stop.is_set():
            try:
                json.loads(path.read_text(encoding="utf-8"))
            except (ValueError, OSError) as exc:
                invalid.append(exc)
                observed_truncation.set()
            reading.set()

    def exposed_write(file, text, *args, **kwargs):
        if file != path:
            return original(file, text, *args, **kwargs)
        # Rend déterministe la fenêtre entre troncature et écriture de l'ancienne méthode.
        with file.open("w", encoding="utf-8") as stream:
            observed_truncation.wait(2)
            stream.write(text)
        return len(text)

    monkeypatch.setattr(Path, "write_text", exposed_write)
    reader = threading.Thread(target=read)
    reader.start()
    try:
        assert reading.wait(2)
        for number in range(50):
            host._save({"number": 1, "body": str(number) * 100})
    finally:
        stop.set()
        reader.join(timeout=5)
    assert not reader.is_alive()
    assert not invalid


def test_remplacement_reessaie_et_nettoie_le_fichier_temporaire(tmp_path, monkeypatch):
    host = LocalHost(tmp_path / "depot.git")
    host._save({"number": 1, "body": "ancien"})
    replace = os.replace
    attempts = 0

    def blocked_once(source, destination):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise PermissionError("lecteur Windows")
        replace(source, destination)

    monkeypatch.setattr(os, "replace", blocked_once)
    host._save({"number": 1, "body": "nouveau"})
    assert attempts == 2
    assert host._load(1)["body"] == "nouveau"

    def blocked(*_):
        raise PermissionError("lecteur Windows")

    monkeypatch.setattr(os, "replace", blocked)
    with pytest.raises(PermissionError):
        host._save({"number": 1, "body": "échec"})
    assert host._load(1)["body"] == "nouveau"
    assert not list(host.folder.glob("*.tmp"))


def _proposal():
    return {"number": 1, "branch": "branche", "title": "Titre", "body": "",
            "author": "auteur", "state": "open", "head": "abc", "created_at": "date",
            "merged_commit": None, "reviews": [], "comments": []}


def test_verrou_exclut_deux_fils_et_garde_les_avis(tmp_path, monkeypatch):
    first = LocalHost(tmp_path / "depot.git")
    second = LocalHost(tmp_path / "depot.git")
    first._save(_proposal())
    entered = threading.Event()
    release = threading.Event()
    second_entered = threading.Event()
    original_load = LocalHost._load

    def load(host, number):
        data = original_load(host, number)
        if host is first:
            entered.set()
            assert release.wait(5)
        else:
            second_entered.set()
        return data

    monkeypatch.setattr(LocalHost, "_load", load)
    monkeypatch.setattr(LocalHost, "_head", lambda *_: "abc")
    monkeypatch.setattr(LocalHost, "current_account", lambda host: "alice" if host is first else "bob")
    with ThreadPoolExecutor(max_workers=2) as pool:
        one = pool.submit(first.submit_review, 1, "approve", "avis 1")
        try:
            assert entered.wait(5)
            two = pool.submit(second.submit_review, 1, "approve", "avis 2")
            assert not second_entered.wait(0.2)
        finally:
            release.set()
        one.result(timeout=5)
        two.result(timeout=5)
    assert {review.account for review in first.get_reviews(1)} == {"alice", "bob"}


def _process_operation(folder, operation, account, entered, release, started, results):
    from skifer_atlas.githost import local

    class InstrumentedHost(LocalHost):
        def _head(self, branch):
            return "abc"

        def current_account(self):
            return account

        def _load(self, number):
            data = super()._load(number)
            if operation == "review":
                entered.set()
                if release is not None and not release.wait(10):
                    raise TimeoutError("attente de libération")
            return data

        def _save(self, data):
            if operation == "create":
                entered.set()
                if release is not None and not release.wait(10):
                    raise TimeoutError("attente de libération")
            super()._save(data)

    local.run_git = lambda *args, **kwargs: ""
    host = InstrumentedHost(Path(folder))
    started.set()
    if operation == "review":
        host.submit_review(1, "approve", account)
        results.put(account)
    else:
        results.put(host.create_pull_request("branche", account, "").number)


def _two_processes(bare, operation):
    ctx = multiprocessing.get_context("spawn")
    first_entered, second_entered = ctx.Event(), ctx.Event()
    first_started, second_started, release = ctx.Event(), ctx.Event(), ctx.Event()
    results = ctx.Queue()
    first = ctx.Process(target=_process_operation,
                        args=(bare, operation, "alice", first_entered, release,
                              first_started, results))
    second = ctx.Process(target=_process_operation,
                         args=(bare, operation, "bob", second_entered, None,
                               second_started, results))
    first.start()
    try:
        assert first_started.wait(5) and first_entered.wait(5)
        second.start()
        assert second_started.wait(5)
        assert not second_entered.wait(0.3)
    finally:
        release.set()
        first.join(10)
        if second.pid is not None:
            second.join(10)
        for process in (first, second):
            if process.is_alive():
                process.terminate()
                process.join()
    assert first.exitcode == 0 and second.exitcode == 0
    found = {results.get(timeout=2), results.get(timeout=2)}
    results.close()
    return found


def test_deux_processus_conservent_les_avis(tmp_path):
    bare = tmp_path / "depot.git"
    host = LocalHost(bare)
    host._save(_proposal())
    assert _two_processes(bare, "review") == {"alice", "bob"}
    assert {review.account for review in host.get_reviews(1)} == {"alice", "bob"}


def test_deux_creations_simultanees_attribuent_des_numeros_distincts(tmp_path):
    bare = tmp_path / "depot.git"
    assert _two_processes(bare, "create") == {1, 2}
    assert {path.name for path in (bare / "atlas" / "proposals").glob("*.json")} == {
        "1.json", "2.json",
    }
