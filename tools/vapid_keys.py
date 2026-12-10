"""Make the VAPID key pair for web push, once per deployment. Put the output in the server's .env file (never in
git). Changing the keys later means every browser has to subscribe again.

    python3 tools/vapid_keys.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import webpush  # noqa: E402

if __name__ == "__main__":
    public, private = webpush.generate_vapid_keys()
    print(f"VAPID_PUBLIC_KEY={public}")
    print(f"VAPID_PRIVATE_KEY={private}")
    print("VAPID_SUBJECT=mailto:you@example.com")
