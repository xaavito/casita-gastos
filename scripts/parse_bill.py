#!/usr/bin/env python3
"""Reads a PDF from stdin and prints JSON: a utility bill (Edenor, Naturgy, AySA) as expense form fields, or a
credit card statement (ICBC Visa so far) as its lines.

Same patterns as the analysis that started the app (raw.json / import-bills.js). Needs the pypdf in
requirements.txt: older versions drop spaces between words and the patterns miss. Exit 2 with {"error": ...} when the bill is not recognized.
"""
import io
import os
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


MONTHS = dict(ene=1, feb=2, mar=3, abr=4, may=5, jun=6, jul=7, ago=8, sep=9, set=9, oct=10, nov=11, dic=12)
LINE = re.compile(r'(\d\d)\.(\d\d)\.(\d\d) (\d{6})\*? +(.+?) +(?:C\.(\d\d)/(\d\d) +)?([\d.]+,\d\d)(?: +([\d.]+,\d\d))?(?= |$)')
TAX = re.compile(r'(\d\d)\.(\d\d)\.(\d\d) ((?:IIBB|IVA|DB\.RG|IMP)[^\n]*?) {2,}([\d.]+,\d\d) +[\d.]+,\d\d')


def card(t):
    """Statement lines; the text layer repeats some lines, so they are deduplicated."""
    seen, lines = set(), []
    for row in t.splitlines():
        for m in LINE.finditer(row):
            dd, mm, yy, voucher, detail, c, n, ars, usd = m.groups()
            if 'SU PAGO' in detail or 'SALDO' in detail:
                continue
            in_usd = bool(re.search(r'USD\b', detail))
            detail = re.sub(r'\s+', ' ', detail.strip())  # keep account and policy numbers: they tell débitos apart
            key = (dd, mm, yy, voucher, detail.split()[0], ars)
            if key in seen:
                continue
            seen.add(key)
            lines.append(dict(date=f'20{yy}-{mm}-{dd}', voucher=voucher, detail=detail,
                              cuota=int(c) if c else None, cuotas=int(n) if n else None,
                              amount=None if in_usd else num(ars), usd=num(ars) if in_usd else None))
    taxes = [(f'20{m[2]}-{m[1]}-{m[0]}', num(m[4])) for m in TAX.findall(t)]
    if not lines:
        return None
    dates = [x['date'] for x in lines] + [x[0] for x in taxes]
    closing = max(dates)
    # header dates (due, closing, previous and next ones) come scrambled; the due date is the first one after the closing
    header = sorted(f'20{y}-{MONTHS[m.lower()]:02d}-{d}' for d, m, y in re.findall(r'\b(\d\d) (Ene|Feb|Mar|Abr|May|Jun|Jul|Ago|Sep|Set|Oct|Nov|Dic) (\d\d)\b', t))
    due = next((x for x in header if x > closing), None)
    if taxes:
        lines.append(dict(date=closing, voucher='taxes', detail='PERCEPCIONES E IMPUESTOS', cuota=None, cuotas=None,
                          amount=round(sum(x[1] for x in taxes), 2), usd=None))
    return dict(kind='card', bank='ICBC Visa', closing=closing, due=due, lines=lines)


class NeedsPassword(Exception):
    pass


def parse(pdf_bytes, password=''):
    reader = pypdf.PdfReader(io.BytesIO(pdf_bytes))
    # bank statements are often encrypted with an empty user password; some ask for one (usually the ID number)
    if reader.is_encrypted and not reader.decrypt(password):
        raise NeedsPassword()
    text = "\n\f\n".join((p.extract_text() or "") for p in reader.pages)
    low = text.lower()
    if 'total consumos' in low and 'visa' in low:
        return card(text)
    kind = luz if 'edenor' in low else gas if 'naturgy' in low else agua if 'aysa' in low else None
    if not kind:
        return None
    out = kind(text)
    return dict(out, kind='bill') if out['total'] else None


if __name__ == '__main__':
    try:
        bill = parse(sys.stdin.buffer.read(), os.environ.get('PDF_PASSWORD', ''))
        err = 'No parece una factura de Edenor, Naturgy o AySA ni un resumen de tarjeta Visa'
    except NeedsPassword:
        print(json.dumps({'error': 'El PDF tiene contraseña' if not os.environ.get('PDF_PASSWORD') else 'La contraseña no es correcta', 'password': True}, ensure_ascii=False))
        sys.exit(3)
    except Exception as e:  # damaged or encrypted PDF
        bill, err = None, f'No se pudo leer el PDF: {e}'
    if not bill:
        print(json.dumps({'error': err}, ensure_ascii=False))
        sys.exit(2)
    print(json.dumps(bill, ensure_ascii=False))
