"""Concurrence sur le stockage partagé de l'hébergeur local."""

import multiprocessing
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest

from skifer_atlas.githost import local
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
        # Lecture de production (nouvelles tentatives Windows comprises), avec une courte
        # pause : sous Windows, un fichier ouvert en continu bloquerait tout remplacement.
        while not stop.is_set():
            try:
                host._load(1)
            except (ValueError, OSError) as exc:
                invalid.append(exc)
                observed_truncation.set()
            reading.set()
            time.sleep(0.001)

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

    now = [0.0]
    delays = []

    def sleep(delay):
        delays.append(delay)
        now[0] += delay

    monkeypatch.setattr(local, "time", SimpleNamespace(monotonic=lambda: now[0], sleep=sleep))

    def blocked_once(source, destination):
        nonlocal attempts
        attempts += 1
        if attempts <= 7:
            raise PermissionError("lecteur Windows")
        replace(source, destination)

    monkeypatch.setattr(os, "replace", blocked_once)
    host._save({"number": 1, "body": "nouveau"})
    assert attempts == 8
    assert delays[:5] == pytest.approx([0.01, 0.02, 0.04, 0.08, 0.16])
    assert host._load(1)["body"] == "nouveau"

    def blocked(*_):
        raise PermissionError("lecteur Windows")

    monkeypatch.setattr(os, "replace", blocked)
    start = now[0]
    with pytest.raises(PermissionError):
        host._save({"number": 1, "body": "échec"})
    assert now[0] - start == pytest.approx(local._IO_RETRY_TIMEOUT_SECONDS)
    assert host._load(1)["body"] == "nouveau"
    assert not list(host.folder.glob("*.tmp"))


def test_lectures_reessaient_une_erreur_de_partage(tmp_path, monkeypatch):
    host = LocalHost(tmp_path / "depot.git")
    host._save(_proposal())
    read_text = Path.read_text
    attempts = 0

    def transient(path, *args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts in (1, 3):
            raise PermissionError("remplacement en cours")
        return read_text(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", transient)
    monkeypatch.setattr(local, "time", SimpleNamespace(monotonic=lambda: 0, sleep=lambda _: None))
    monkeypatch.setattr(LocalHost, "_head", lambda *_: "abc")
    assert host._load(1)["number"] == 1
    assert [pull.number for pull in host.list_pull_requests()] == [1]
    assert attempts == 4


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
    assert {path.name for path in (bare / "atlas" / "proposals").iterdir()} == {
        "1.json", "2.json",
    }
    assert (bare / "atlas" / "proposals.lock").is_file()
