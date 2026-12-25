#!/usr/bin/env python3
"""Reads one utility bill PDF (Edenor, Naturgy or AySA) from stdin and prints the expense form fields as JSON.

Same patterns as the analysis that started the app (raw.json / import-bills.js). Needs the pypdf in
requirements.txt: older versions drop spaces between words and the patterns miss. Exit 2 with {"error": ...} when the bill is not recognized.
"""
import io
import json
import re
import sys
from datetime import date, timedelta

import pypdf


def num(s):
    return float(s.replace('.', '').replace(',', '.')) if s is not None else None


def d(s):
    if not s:
        return None
    dd, mm, yy = s.split('/')
    return f"{yy if len(yy) == 4 else '20' + yy}-{mm}-{dd}"


def g(p, t, f=0):
    m = re.search(p, t, re.S)
    return m.group(1 + f) if m else None


def luz(t):
    tarifa = g(r"Tarifa T1-(R\d)", t)
    return dict(service='luz', number=g(r"Liquidación de Servicio Público N° (\S+)", t),
                emision=d(g(r"Emisión (\d\d/\d\d/\d{4})", t)), venc=d(g(r"Total AL VENCIMIENTO (\d\d/\d\d/\d{4})", t)),
                total=num(g(r"TOTAL A PAGAR \$ ([\d.,]+)", t)),
                desde=d(g(r"Período de consumo: (\S+) AL (\S+)", t)), hasta=d(g(r"Período de consumo: (\S+) AL (\S+)", t, 1)),
                consumo=num(g(r"Total Consumo ([\d.,]+) kWh en", t)),
                fijo=num(g(r"Cargo fijo ([\d.,]+)\n", t)), variable=num(g(r"\nCargo variable(?: sin subsidio)? ([\d.,]+)\n", t)),
                tarifa=tarifa)


def gas(t):
    em = re.search(r"(\d\d/\d\d/\d\d) +(\d\d/\d\d)-\d+ Mensual", t)
    return dict(service='gas', number=g(r"(0004\d{9})", t), emision=d(em.group(1)) if em else None, venc=None,
                total=num(g(r"\n\$ +([\d.,]+)\n", t)),
                desde=d(g(r"Anterior (\d\d/\d\d/\d\d)", t)), hasta=d(g(r"Actual +(\d\d/\d\d/\d\d)", t)),
                consumo=num(g(r"\( +([\d,]+) m3 \*", t)),
                fijo=num(g(r"Cargo fijo +([\d.,]+)", t)), variable=num(g(r"m3 \* [\d,]+\) +([\d.,]+)", t)))


def agua(t):
    lectura, dias = d(g(r"\d\d/\d\d/\d{4} [\d.]+ (\d\d/\d\d/\d{4}) [\d.]+ \d+ \d+ m3", t)), g(r"\d\d/\d\d/\d{4} [\d.]+ \d\d/\d\d/\d{4} [\d.]+ (\d+) \d+ m3", t)
    desde = (date.fromisoformat(lectura) - timedelta(days=int(dias))).isoformat() if lectura and dias else None
    m3 = g(r"Total m3 (\d+) m3", t)
    return dict(service='agua', number=g(r"Nº (\S+)\nFecha de emisión", t),
                emision=d(g(r"Fecha de emisión: (\S+)", t)), venc=d(g(r"Vencimiento (\S+) Total a pagar", t)),
                total=num(g(r"Total a pagar \$ ([\d.,]+)", t)), desde=desde, hasta=lectura,
                consumo=float(m3) if m3 else None,
                fijo=num(g(r"Cargo Fijo \(ver cálculo al dorso\) ([\d.,]+)", t)), variable=num(g(r"Ver cálculo al dorso ([\d.,]+)", t)))


def parse(pdf_bytes):
    text = "\n\f\n".join((p.extract_text() or "") for p in pypdf.PdfReader(io.BytesIO(pdf_bytes)).pages)
    low = text.lower()
    kind = luz if 'edenor' in low else gas if 'naturgy' in low else agua if 'aysa' in low else None
    if not kind:
        return None
    out = kind(text)
    return out if out['total'] else None


if __name__ == '__main__':
    try:
        bill = parse(sys.stdin.buffer.read())
        err = 'No parece una factura de Edenor, Naturgy o AySA'
    except Exception as e:  # damaged or encrypted PDF
        bill, err = None, f'No se pudo leer el PDF: {e}'
    if not bill:
        print(json.dumps({'error': err}, ensure_ascii=False))
        sys.exit(2)
    print(json.dumps(bill, ensure_ascii=False))
