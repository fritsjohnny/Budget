package com.budget.app.neural;

import java.util.Calendar;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Expands unambiguous Brazilian currency and dates before local synthesis. */
public final class PortugueseSpeech {
  private static final String[] SMALL = {"zero","um","dois","três","quatro","cinco","seis","sete","oito","nove","dez","onze","doze","treze","quatorze","quinze","dezesseis","dezessete","dezoito","dezenove"};
  private static final String[] TENS = {"","","vinte","trinta","quarenta","cinquenta","sessenta","setenta","oitenta","noventa"};
  private static final String[] HUNDREDS = {"","cento","duzentos","trezentos","quatrocentos","quinhentos","seiscentos","setecentos","oitocentos","novecentos"};
  private static final String[] MONTHS = {"janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"};
  private static final Pattern MONEY = Pattern.compile("R\\$\\s*((?:\\d{1,3}(?:\\.\\d{3})+|\\d+),\\d{2}|(?:\\d{1,3}(?:\\.\\d{3})+|\\d+))(?!\\d|[.,]\\d)");
  private static final Pattern DATE = Pattern.compile("(?<!\\d)(\\d{2})/(\\d{2})/(\\d{4})(?!\\d)");
  private PortugueseSpeech() {}
  private static String under1000(int n) {
    if (n < 20) return SMALL[n];
    if (n < 100) return TENS[n / 10] + (n % 10 == 0 ? "" : " e " + SMALL[n % 10]);
    if (n == 100) return "cem";
    return HUNDREDS[n / 100] + (n % 100 == 0 ? "" : " e " + under1000(n % 100));
  }
  public static String number(long n) {
    if (n < 0 || n >= 1000000000000L) throw new IllegalArgumentException();
    if (n < 1000) return under1000((int)n);
    long[] scales = {1000000000L,1000000L,1000L};
    String[] singular = {"bilhão","milhão","mil"}, plural = {"bilhões","milhões","mil"};
    String result = "";
    for (int i=0;i<scales.length;i++) {
      int group = (int)(n / scales[i]);
      if (group == 0) continue;
      n %= scales[i];
      String part = i == 2 && group == 1 ? "mil" : under1000(group) + " " + (group == 1 ? singular[i] : plural[i]);
      result += (result.isEmpty() ? "" : " ") + part;
    }
    if (n > 0) result += (n < 100 || n % 100 == 0 ? " e " : " ") + under1000((int)n);
    return result;
  }
  public static String normalize(String text) {
    Matcher money = MONEY.matcher(text);
    StringBuffer out = new StringBuffer();
    while (money.find()) {
      String raw = money.group(1).replace(".", "");
      String replacement = money.group();
      try {
        String[] parts = raw.split(",");
        long reais = Long.parseLong(parts[0]);
        int cents = parts.length == 2 ? Integer.parseInt(parts[1]) : 0;
        if (reais < 1000000000000L) {
          String main = reais == 0 && cents > 0 ? "" : number(reais) +
            (reais == 1 ? " real" : reais >= 1000000 && reais % 1000000 == 0 ? " de reais" : " reais");
          String cent = cents == 0 ? "" : number(cents) + (cents == 1 ? " centavo" : " centavos");
          replacement = main + (!main.isEmpty() && !cent.isEmpty() ? " e " : "") + cent;
        }
      } catch (RuntimeException ignored) {}
      money.appendReplacement(out, Matcher.quoteReplacement(replacement));
    }
    money.appendTail(out);
    Matcher date = DATE.matcher(out.toString());
    StringBuffer dated = new StringBuffer();
    while (date.find()) {
      String replacement = date.group();
      try {
        int day = Integer.parseInt(date.group(1)), month = Integer.parseInt(date.group(2)), year = Integer.parseInt(date.group(3));
        Calendar c = Calendar.getInstance(Locale.ROOT);
        c.clear(); c.setLenient(false); c.set(year, month-1, day); c.getTime();
        if (year >= 1000 && month >= 1 && month <= 12)
          replacement = (day == 1 ? "primeiro" : number(day)) + " de " + MONTHS[month-1] + " de " + number(year);
      } catch (RuntimeException ignored) {}
      date.appendReplacement(dated, Matcher.quoteReplacement(replacement));
    }
    date.appendTail(dated);
    return dated.toString();
  }
}
